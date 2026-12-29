import { afterAll, describe, expect, it } from 'vitest';
import {
  LadybugGraphManager,
  LadybugQueryError,
  type GraphSnapshotInput,
} from '../src/ladybug.js';

describe('LadybugDB Embedded Property-Graph Engine (@ladybugdb/core)', () => {
  const manager = new LadybugGraphManager();

  afterAll(async () => {
    await manager.closeAll();
  });

  const thamesSnapshot: GraphSnapshotInput = {
    nodes: [
      {
        id: 'sup_1',
        entity_type: 'supplier',
        label: 'Midlands Cable Ltd',
        subtitle: 'SUP-01 · 5d lead',
        traversable: true,
        properties: { code: 'SUP-01', lead_time_days: 5 },
      },
      {
        id: 'prod_1',
        entity_type: 'product',
        label: 'SKU-100 — 2.5mm Twin & Earth',
        subtitle: 'Stock 12 / Reorder 50',
        traversable: true,
        properties: { sku: 'SKU-100', stock_qty: 12, reorder_point: 50 },
      },
      {
        id: 'act_stock_1',
        entity_type: 'action',
        label: 'Reorder SKU-100 from Midlands Cable',
        subtitle: 'stockout_risk · £1,200',
        status: 'open',
        rep_code: 'HOUSE',
        traversable: false,
        properties: { playbook: 'stockout_risk', status: 'open' },
      },
      {
        id: 'cust_a',
        entity_type: 'customer',
        label: 'Oakwood Builders Ltd',
        subtitle: 'RG1 · REP_ALICE',
        rep_code: 'REP_ALICE',
        traversable: true,
        properties: { rep_code: 'REP_ALICE', terms_days: 30 },
      },
      {
        id: 'cust_b',
        entity_type: 'customer',
        label: 'Berkshire Electrical Ltd',
        subtitle: 'RG2 · REP_ALICE',
        rep_code: 'REP_ALICE',
        traversable: true,
        properties: { rep_code: 'REP_ALICE', terms_days: 45 },
      },
      {
        id: 'cust_other_rep',
        entity_type: 'customer',
        label: 'Henley Plumbing Ltd',
        subtitle: 'RG9 · REP_BOB',
        rep_code: 'REP_BOB',
        traversable: true,
        properties: { rep_code: 'REP_BOB', terms_days: 30 },
      },
      {
        id: 'inv_b1',
        entity_type: 'invoice',
        label: 'INV-2026-009',
        subtitle: 'Due 2026-10-01 · Open £4,250',
        status: 'open',
        rep_code: 'REP_ALICE',
        traversable: false,
        properties: { status: 'open', open_balance_gbp: 4250 },
      },
      {
        id: 'pay_b1',
        entity_type: 'payment',
        label: 'BACS-8841',
        subtitle: '2026-10-15 · £1,000',
        status: 'settled',
        rep_code: 'REP_ALICE',
        traversable: false,
        properties: { amount_gbp: 1000 },
      },
    ],
    edges: [
      { edge_id: 'e1', from_id: 'sup_1', to_id: 'prod_1', link_type: 'SUPPLIES', kind: 'compiled' },
      { edge_id: 'e2', from_id: 'prod_1', to_id: 'act_stock_1', link_type: 'TRIGGERS', kind: 'compiled' },
      { edge_id: 'e3', from_id: 'cust_a', to_id: 'cust_b', link_type: 'SUBSIDIARY_OF', kind: 'custom' },
      { edge_id: 'e4', from_id: 'cust_b', to_id: 'inv_b1', link_type: 'OWES', kind: 'compiled' },
      { edge_id: 'e5', from_id: 'inv_b1', to_id: 'pay_b1', link_type: 'SETTLED_BY', kind: 'compiled' },
      { edge_id: 'e6', from_id: 'cust_a', to_id: 'cust_other_rep', link_type: 'REFERRED_BY', kind: 'custom' },
    ],
  };

  it('syncs a company graph with snapshot-hash caching and runs 1..3 hop openCypher traversals', async () => {
    const firstSync = await manager.syncCompanyGraph('comp_thames', thamesSnapshot);
    expect(firstSync.engine).toBe('ladybugdb');
    expect(firstSync.synced).toBe(true);
    expect(firstSync.cached).toBe(false);
    expect(firstSync.node_count).toBe(8);
    expect(firstSync.edge_count).toBe(6);

    // Second identical sync hits the deterministic SHA-256 snapshot cache
    const secondSync = await manager.syncCompanyGraph('comp_thames', thamesSnapshot);
    expect(secondSync.synced).toBe(false);
    expect(secondSync.cached).toBe(true);
    expect(secondSync.version_hash).toBe(firstSync.version_hash);

    // 1-hop from supplier returns product only
    const hop1 = await manager.traverseMultiHop('comp_thames', {
      entity_id: 'sup_1',
      max_hops: 1,
    });
    expect(hop1).not.toBeNull();
    expect(hop1!.engine).toBe('ladybugdb');
    expect(hop1!.nodes.map((n) => n.id)).toEqual(['prod_1']);
    expect(hop1!.nodes[0]!.hop_distance).toBe(1);

    // 2-hop from supplier reaches product (1) AND stockout action (2)
    const hop2 = await manager.traverseMultiHop('comp_thames', {
      entity_id: 'sup_1',
      max_hops: 2,
    });
    expect(hop2!.nodes.map((n) => n.id)).toEqual(['prod_1', 'act_stock_1']);
    expect(hop2!.nodes.find((n) => n.id === 'act_stock_1')?.hop_distance).toBe(2);
    expect(hop2!.edges.map((e) => e.link_type).sort()).toEqual(['SUPPLIES', 'TRIGGERS']);

    // 3-hop from cust_a traverses custom SUBSIDIARY_OF -> cust_b -> OWES -> inv_b1 -> SETTLED_BY -> pay_b1
    const hop3 = await manager.traverseMultiHop('comp_thames', {
      entity_id: 'cust_a',
      max_hops: 3,
      rep_code: 'REP_ALICE',
    });
    const ids = hop3!.nodes.map((n) => n.id);
    expect(ids).toContain('cust_b');
    expect(ids).toContain('inv_b1');
    expect(ids).toContain('pay_b1');
    // REP_BOB customer MUST be filtered out for REP_ALICE
    expect(ids).not.toContain('cust_other_rep');
  });

  it('finds multi-hop SHORTEST paths across compiled and custom links with RBAC filtering', async () => {
    const supToAct = await manager.findShortestPath('comp_thames', {
      from_id: 'sup_1',
      to_id: 'act_stock_1',
      max_hops: 4,
    });
    expect(supToAct.found).toBe(true);
    expect(supToAct.hop_count).toBe(2);
    expect(supToAct.nodes.map((n) => n.id)).toEqual(['sup_1', 'prod_1', 'act_stock_1']);
    expect(supToAct.edges.map((e) => e.link_type)).toEqual(['SUPPLIES', 'TRIGGERS']);

    const custToPay = await manager.findShortestPath('comp_thames', {
      from_id: 'cust_a',
      to_id: 'pay_b1',
      max_hops: 4,
      rep_code: 'REP_ALICE',
    });
    expect(custToPay.found).toBe(true);
    expect(custToPay.hop_count).toBe(3);
    expect(custToPay.nodes.map((n) => n.id)).toEqual(['cust_a', 'cust_b', 'inv_b1', 'pay_b1']);

    // Cross-rep shortest path is blocked for REP_ALICE
    const blockedPath = await manager.findShortestPath('comp_thames', {
      from_id: 'cust_a',
      to_id: 'cust_other_rep',
      max_hops: 4,
      rep_code: 'REP_ALICE',
    });
    expect(blockedPath.found).toBe(false);
  });

  it('isolates companies in separate LadybugDB instances and enforces strictly read-only openCypher', async () => {
    await manager.syncCompanyGraph('comp_north', {
      nodes: [
        {
          id: 'north_cust_1',
          entity_type: 'customer',
          label: 'Northern Steel Co',
          subtitle: 'LS1',
          traversable: true,
          properties: {},
        },
      ],
      edges: [],
    });

    // Querying comp_north cannot see any comp_thames nodes
    const northRes = await manager.executeReadOnlyCypher(
      'comp_north',
      'MATCH (n:OntologyNode) RETURN n.id AS id, n.label AS label',
    );
    expect(northRes.engine).toBe('ladybugdb');
    expect(northRes.rows).toEqual([{ id: 'north_cust_1', label: 'Northern Steel Co' }]);

    // Aggregation query on comp_thames works cleanly
    const aggRes = await manager.executeReadOnlyCypher(
      'comp_thames',
      'MATCH (n:OntologyNode)-[r:ONTOLOGY_EDGE]->(m:OntologyNode) RETURN r.link_type AS link, COUNT(*) AS cnt ORDER BY link ASC',
    );
    expect(aggRes.columns).toEqual(['link', 'cnt']);
    expect(aggRes.row_count).toBe(6);

    // Write / mutation / multi-statement Cypher queries are strictly rejected
    const forbiddenQueries = [
      'CREATE (:OntologyNode {id: "hack", entity_type: "customer", label: "Hacked", subtitle: "", badge: "", status: "", rep_code: "", traversable: false, properties_json: "{}"})',
      'MATCH (n:OntologyNode) DELETE n',
      'MATCH (n:OntologyNode) SET n.label = "pwned"',
      'DROP TABLE OntologyNode',
      'MATCH (n:OntologyNode) RETURN n.id; MATCH (m:OntologyNode) RETURN m.id',
    ];
    for (const bad of forbiddenQueries) {
      await expect(manager.executeReadOnlyCypher('comp_thames', bad)).rejects.toThrow(
        LadybugQueryError,
      );
    }
  });
});
