import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Package, Plus, Truck } from 'lucide-react';
import type { Role } from '@yastr/ontology';
import { api, ApiError, type CrmProductItem, type CrmSupplierItem } from '../lib/api';
import { formatMoney } from '../lib/utils';
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Panel,
  Reveal,
  SectionTitle,
  Select,
  SkeletonRows,
} from './ui';
import { useToast } from './Toast';

export function CatalogPanel({
  role,
  onChanged,
}: {
  role: Role;
  onChanged?: () => void;
}) {
  const { pushToast } = useToast();
  const canCreate = role === 'owner';
  const [products, setProducts] = useState<CrmProductItem[] | null>(null);
  const [suppliers, setSuppliers] = useState<CrmSupplierItem[]>([]);
  const [showAddProduct, setShowAddProduct] = useState(false);
  const [showAddSupplier, setShowAddSupplier] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Supplier form
  const [supCode, setSupCode] = useState('');
  const [supName, setSupName] = useState('');
  const [supEmail, setSupEmail] = useState('');
  const [supLead, setSupLead] = useState('7');

  // Product form
  const [sku, setSku] = useState('');
  const [desc, setDesc] = useState('');
  const [sellGbp, setSellGbp] = useState('');
  const [costGbp, setCostGbp] = useState('');
  const [stockQty, setStockQty] = useState('');
  const [reorderPt, setReorderPt] = useState('');
  const [supplierId, setSupplierId] = useState('');

  const load = useCallback(async () => {
    setError(null);
    try {
      const [prodRes, supRes] = await Promise.all([
        api.listProducts(),
        role === 'owner' ? api.listSuppliers() : null,
      ]);
      setProducts(prodRes.data.items);
      setSuppliers(supRes?.data.items ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load catalog');
    }
  }, [role]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAddSupplier(e: FormEvent) {
    e.preventDefault();
    if (!supCode.trim() || !supName.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await api.createSupplier({
        code: supCode.trim(),
        name: supName.trim(),
        email: supEmail.trim() || null,
        lead_time_days: Number(supLead),
      });
      setSupCode('');
      setSupName('');
      setSupEmail('');
      setShowAddSupplier(false);
      await load();
      pushToast('success', 'Supplier added');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add supplier');
    } finally {
      setSaving(false);
    }
  }

  async function handleAddProduct(e: FormEvent) {
    e.preventDefault();
    if (!sku.trim() || !desc.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await api.createProduct({
        sku: sku.trim(),
        description: desc.trim(),
        sell_price_gbp: Number(sellGbp),
        cost_gbp: Number(costGbp),
        stock_qty: Number(stockQty),
        reorder_point: Number(reorderPt),
        supplier_id: supplierId || null,
      });
      setSku('');
      setDesc('');
      setSellGbp('');
      setCostGbp('');
      setStockQty('');
      setReorderPt('');
      setSupplierId('');
      setShowAddProduct(false);
      await load();
      pushToast('success', 'Product saved, and the stock and margin playbooks compiled');
      onChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add product');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="overflow-hidden">
      <div className="space-y-4 p-5">
        <SectionTitle
          icon={Package}
          hint="Stock levels and unit costs feed the Stockout Risk and Margin Erosion playbooks."
          actions={
            canCreate && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  aria-expanded={showAddSupplier}
                  onClick={() => {
                    setShowAddSupplier((v) => !v);
                    setShowAddProduct(false);
                  }}
                >
                  <Truck className="h-3.5 w-3.5" />
                  Add supplier
                </Button>
                <Button
                  variant={showAddProduct || showAddSupplier ? 'outline' : 'default'}
                  size="sm"
                  aria-expanded={showAddProduct}
                  onClick={() => {
                    setShowAddProduct((v) => !v);
                    setShowAddSupplier(false);
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add product
                </Button>
              </>
            )
          }
        >
          Catalog{products ? ` (${products.length})` : ''}
        </SectionTitle>

        {error && <Banner tone="error">{error}</Banner>}

        <Reveal open={showAddSupplier}>
          <Panel>
            <form onSubmit={(e) => void handleAddSupplier(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Supplier name">
                <Input value={supName} onChange={(e) => setSupName(e.target.value)} required />
              </Field>
              <Field label="Code">
                <Input placeholder="SUP-01" value={supCode} onChange={(e) => setSupCode(e.target.value)} required />
              </Field>
              <Field label="Orders email (optional)">
                <Input type="email" value={supEmail} onChange={(e) => setSupEmail(e.target.value)} />
              </Field>
              <Field label="Lead time (days)">
                <Input
                  type="number"
                  min={0}
                  max={365}
                  step={1}
                  value={supLead}
                  onChange={(e) => setSupLead(e.target.value)}
                  required
                />
              </Field>
              <div className="flex justify-end gap-2 sm:col-span-2 lg:col-span-4">
                <Button type="button" variant="ghost" size="sm" onClick={() => setShowAddSupplier(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" loading={saving}>
                  Save supplier
                </Button>
              </div>
            </form>
          </Panel>
        </Reveal>

        <Reveal open={showAddProduct}>
          <Panel>
            <form onSubmit={(e) => void handleAddProduct(e)} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Field label="SKU">
                <Input placeholder="VAL-22" value={sku} onChange={(e) => setSku(e.target.value)} required />
              </Field>
              <Field label="Description" className="col-span-2 max-lg:order-first lg:col-span-1">
                <Input value={desc} onChange={(e) => setDesc(e.target.value)} required />
              </Field>
              <Field label="Supplier" className="lg:col-span-2">
                <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">None</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Sell price (£)">
                <Input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={sellGbp}
                  onChange={(e) => setSellGbp(e.target.value)}
                  required
                />
              </Field>
              <Field label="Unit cost (£)">
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  value={costGbp}
                  onChange={(e) => setCostGbp(e.target.value)}
                  required
                />
              </Field>
              <Field label="In stock">
                <Input
                  type="number"
                  min="0"
                  step="1"
                  value={stockQty}
                  onChange={(e) => setStockQty(e.target.value)}
                  required
                />
              </Field>
              <Field label="Reorder point">
                <Input
                  type="number"
                  min="0"
                  step="1"
                  value={reorderPt}
                  onChange={(e) => setReorderPt(e.target.value)}
                  required
                />
              </Field>
              <div className="col-span-2 flex justify-end gap-2 lg:col-span-4">
                <Button type="button" variant="ghost" size="sm" onClick={() => setShowAddProduct(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" loading={saving}>
                  Save product
                </Button>
              </div>
            </form>
          </Panel>
        </Reveal>
      </div>

      {products === null ? (
        !error && <SkeletonRows rows={5} />
      ) : products.length === 0 ? (
        <EmptyState icon={Package} title="No products yet">
          Add one below its reorder point or margin floor and yastr will raise an action for it.
        </EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="yastr-table yastr-table-flush">
            <thead>
              <tr>
                <th>Product</th>
                <th className="hidden md:table-cell">Supplier</th>
                <th className="text-right!">Sell</th>
                {role === 'owner' && <th className="hidden text-right! sm:table-cell">Cost</th>}
                {role === 'owner' && <th className="text-right!">Margin</th>}
                <th className="text-right!">Stock / reorder</th>
              </tr>
            </thead>
            <tbody className="yastr-stagger">
              {products.map((p) => {
                const lowStock = p.stock_qty <= p.reorder_point;
                const lowMargin = p.gross_margin_12m !== undefined && p.gross_margin_12m < 20;
                return (
                  <tr key={p.id}>
                    <td>
                      <div className="font-mono font-medium text-white">{p.sku}</div>
                      <div className="text-zinc-400">{p.description}</div>
                    </td>
                    <td className="hidden md:table-cell">{p.supplier_name ?? '—'}</td>
                    <td className="yastr-table-num">{formatMoney(p.sell_price)}</td>
                    {role === 'owner' && (
                      <td className="yastr-table-num hidden sm:table-cell">{p.cost ? formatMoney(p.cost) : '—'}</td>
                    )}
                    {role === 'owner' && (
                      <td className="yastr-table-num">
                        {p.gross_margin_12m === undefined ? (
                          '—'
                        ) : (
                          <Badge variant={lowMargin ? 'high' : 'success'}>{p.gross_margin_12m}%</Badge>
                        )}
                      </td>
                    )}
                    <td className="yastr-table-num">
                      <span className={lowStock ? 'font-medium text-rose-300' : undefined}>{p.stock_qty}</span>
                      <span className="text-zinc-500"> / {p.reorder_point}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
