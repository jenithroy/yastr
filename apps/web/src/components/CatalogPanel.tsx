import { useCallback, useEffect, useState } from 'react';
import { Package, Plus, Truck } from 'lucide-react';
import type { Role } from '@yastr/ontology';
import { api, ApiError, type CrmProductItem, type CrmSupplierItem } from '../lib/api';
import { formatMoney } from '../lib/utils';
import { Badge, Button, Card, Input } from './ui';

export function CatalogPanel({
  role,
  onChanged,
}: {
  role: Role;
  onChanged?: () => void;
}) {
  const canCreate = role === 'owner';
  const [products, setProducts] = useState<CrmProductItem[]>([]);
  const [suppliers, setSuppliers] = useState<CrmSupplierItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAddProduct, setShowAddProduct] = useState(false);
  const [showAddSupplier, setShowAddSupplier] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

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
  const [stockQty, setStockQty] = useState('5');
  const [reorderPt, setReorderPt] = useState('15');
  const [supplierId, setSupplierId] = useState('');

  const load = useCallback(async () => {
    setError(null);
    try {
      const [prodRes, supRes] = await Promise.all([
        api.listProducts().catch(() => ({ data: { items: [] as CrmProductItem[] } })),
        role === 'owner'
          ? api.listSuppliers().catch(() => ({ data: { items: [] as CrmSupplierItem[] } }))
          : Promise.resolve({ data: { items: [] as CrmSupplierItem[] } }),
      ]);
      setProducts(prodRes.data.items);
      setSuppliers(supRes.data.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load catalog');
    } finally {
      setLoading(false);
    }
  }, [role]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAddSupplier(e: React.FormEvent) {
    e.preventDefault();
    if (!supCode.trim() || !supName.trim()) return;
    setSaving(true);
    setError(null);
    setBanner(null);
    try {
      await api.createSupplier({
        code: supCode.trim(),
        name: supName.trim(),
        email: supEmail.trim() || null,
        lead_time_days: Number(supLead) || 7,
      });
      setSupCode('');
      setSupName('');
      setSupEmail('');
      setShowAddSupplier(false);
      setBanner('Supplier added.');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add supplier');
    } finally {
      setSaving(false);
    }
  }

  async function handleAddProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!sku.trim() || !desc.trim()) return;
    setSaving(true);
    setError(null);
    setBanner(null);
    try {
      await api.createProduct({
        sku: sku.trim(),
        description: desc.trim(),
        sell_price_gbp: Number(sellGbp) || 10,
        cost_gbp: Number(costGbp) || 5,
        stock_qty: Number(stockQty) || 0,
        reorder_point: Number(reorderPt) || 10,
        supplier_id: supplierId || null,
      });
      setSku('');
      setDesc('');
      setSellGbp('');
      setCostGbp('');
      setShowAddProduct(false);
      setBanner('Product saved and inventory/margin playbooks compiled.');
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add product');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Package className="h-4 w-4 text-slate-600" />
            <h2 className="text-sm font-semibold text-slate-900">
              Native Catalog &amp; Inventory (Stockout &amp; Margin Feed)
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Track SKUs, reorder points, and unit costs to compile Stockout Risk and Margin Erosion playbooks automatically.
          </p>
        </div>

        {canCreate && (
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setShowAddSupplier((v) => !v);
                setShowAddProduct(false);
              }}
            >
              <Truck className="h-3.5 w-3.5" />
              Add Supplier
            </Button>
            <Button
              variant="default"
              size="sm"
              onClick={() => {
                setShowAddProduct((v) => !v);
                setShowAddSupplier(false);
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              Add SKU
            </Button>
          </div>
        )}
      </div>

      {banner && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {banner}
        </div>
      )}
      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      {showAddSupplier && (
        <form
          onSubmit={(e) => void handleAddSupplier(e)}
          className="grid grid-cols-1 gap-2.5 rounded-md border border-slate-200 bg-slate-50 p-3.5 text-xs sm:grid-cols-4"
        >
          <Input placeholder="Code (e.g. SUP-01)" value={supCode} onChange={(e) => setSupCode(e.target.value)} required />
          <Input placeholder="Supplier name" value={supName} onChange={(e) => setSupName(e.target.value)} required />
          <Input placeholder="Orders email" type="email" value={supEmail} onChange={(e) => setSupEmail(e.target.value)} />
          <div className="flex items-center gap-2">
            <Input
              placeholder="Lead days"
              type="number"
              min={0}
              value={supLead}
              onChange={(e) => setSupLead(e.target.value)}
            />
            <Button type="submit" size="sm" disabled={saving}>
              Save
            </Button>
          </div>
        </form>
      )}

      {showAddProduct && (
        <form
          onSubmit={(e) => void handleAddProduct(e)}
          className="grid grid-cols-1 gap-2.5 rounded-md border border-slate-200 bg-slate-50 p-3.5 text-xs sm:grid-cols-3 lg:grid-cols-6"
        >
          <Input placeholder="SKU (e.g. VAL-22)" value={sku} onChange={(e) => setSku(e.target.value)} required />
          <Input placeholder="Description" value={desc} onChange={(e) => setDesc(e.target.value)} required />
          <Input placeholder="Sell £" type="number" step="0.01" min="0.01" value={sellGbp} onChange={(e) => setSellGbp(e.target.value)} required />
          <Input placeholder="Cost £" type="number" step="0.01" min="0" value={costGbp} onChange={(e) => setCostGbp(e.target.value)} required />
          <div className="grid grid-cols-2 gap-1.5">
            <Input placeholder="Stock" type="number" min="0" value={stockQty} onChange={(e) => setStockQty(e.target.value)} />
            <Input placeholder="Reorder" type="number" min="0" value={reorderPt} onChange={(e) => setReorderPt(e.target.value)} />
          </div>
          <div className="flex items-center gap-1.5">
            <select
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              className="h-8 w-full rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700"
            >
              <option value="">No supplier</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <Button type="submit" size="sm" disabled={saving}>
              Save
            </Button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="text-xs text-slate-400">Loading catalog...</div>
      ) : products.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
          No native SKUs recorded yet. Add a SKU below its reorder point or margin floor to trigger Stockout Risk or Margin Erosion playbooks.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-400">
                <th className="py-2 pr-3 font-medium">SKU</th>
                <th className="py-2 pr-3 font-medium">Description</th>
                <th className="py-2 pr-3 font-medium">Sell</th>
                {role === 'owner' && <th className="py-2 pr-3 font-medium">Cost / Margin</th>}
                <th className="py-2 pr-3 font-medium">Stock / Min</th>
                <th className="py-2 font-medium">Supplier</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {products.map((p) => {
                const lowStock = p.stock_qty <= p.reorder_point;
                const lowMargin = p.gross_margin_12m !== undefined && p.gross_margin_12m < 20;
                return (
                  <tr key={p.id}>
                    <td className="py-2 pr-3 font-mono font-medium text-slate-900">{p.sku}</td>
                    <td className="py-2 pr-3 text-slate-700">{p.description}</td>
                    <td className="py-2 pr-3 font-mono text-slate-900">{formatMoney(p.sell_price)}</td>
                    {role === 'owner' && (
                      <td className="py-2 pr-3 font-mono">
                        <span>{p.cost ? formatMoney(p.cost) : '—'}</span>
                        {p.gross_margin_12m !== undefined && (
                          <Badge variant={lowMargin ? 'high' : 'success'} className="ml-1.5">
                            {p.gross_margin_12m}%
                          </Badge>
                        )}
                      </td>
                    )}
                    <td className="py-2 pr-3 font-mono">
                      <Badge variant={lowStock ? 'high' : 'muted'}>
                        {p.stock_qty} / {p.reorder_point}
                      </Badge>
                    </td>
                    <td className="py-2 text-slate-500">{p.supplier_name ?? '—'}</td>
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
