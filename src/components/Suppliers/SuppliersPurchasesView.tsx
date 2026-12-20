import React, { useMemo, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { Product, PurchaseInvoice, PurchaseItem, Supplier, TVARate } from '../../types';
import { can } from '../../core/rbac';
import { formatDZD } from '../../core/display';
import { dzdToCentimes, centimesToDzd, mulCentimesByQty } from '../../core/money';
import { calculateNewPMP } from '../../utils/accounting';
import {
  Truck,
  Plus,
  Search,
  Building2,
  Phone,
  MapPin,
  FileCheck,
  Receipt,
  PackagePlus,
  DollarSign,
  X,
  CheckCircle,
  AlertCircle,
  ArrowRight,
  TrendingUp,
  CreditCard,
  Banknote,
  FileText,
  Pencil,
  Trash2,
} from 'lucide-react';

export const SuppliersPurchasesView: React.FC = () => {
  const {
    suppliers,
    products,
    purchases,
    addSupplier,
    updateSupplier,
    deleteSupplier,
    recordPurchaseReception,
    deletePurchaseReceipt,
    updatePurchaseReceipt,
    settleSupplierDebt,
    addProduct,
    session,
    language,
  } = useApp();
  const isAr = language === 'ar';
  const canEditReceipts = can(session?.role ?? 'cashier', 'products.edit');

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSupplier, setSelectedSupplier] = useState<Supplier>(suppliers[0]);
  const [showAddSupplierModal, setShowAddSupplierModal] = useState(false);
  const [showReceptionModal, setShowReceptionModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [settleAmount, setSettleAmount] = useState(0);
  const [settleMethod, setSettleMethod] = useState<'ESPECES' | 'VIREMENT' | 'CHEQUE'>('CHEQUE');
  const [settleRef, setSettleRef] = useState('');
  // M9 (institutional audit): settlement failures surface in-modal (the
  // context now guards: login, overpayment, till lane).
  const [paymentError, setPaymentError] = useState('');
  // M7: supplier-create NIF failures surface in-modal.
  const [addSupMsg, setAddSupMsg] = useState('');

  // Reception lines form state
  const [receptionItems, setReceptionItems] = useState<PurchaseItem[]>([]);
  const [paymentMode, setPaymentMode] = useState<'ESPECES' | 'VIREMENT' | 'CHEQUE' | 'CREDIT'>('CREDIT');
  const [amountPaidInput, setAmountPaidInput] = useState('0');
  const [receptionNote, setReceptionNote] = useState('');

  // Active item row builder inside reception modal
  const [selectedProductId, setSelectedProductId] = useState<number>(products[0]?.id || 1);
  // P1 (v1.4.4): instant product search in reception — same match pattern as
  // the POS catalog (FR/AR/barcode, live from the first keystroke).
  const [productSearch, setProductSearch] = useState('');
  const [productListOpen, setProductListOpen] = useState(false);
  const [productHighlight, setProductHighlight] = useState(0);
  const filteredReceptionProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    const list = !q
      ? products
      : products.filter(p =>
          p.name_fr.toLowerCase().includes(q) ||
          p.name_ar.includes(productSearch.trim()) ||
          p.barcode.includes(productSearch.trim()));
    return list.slice(0, 60);
  }, [products, productSearch]);
  const [incomingQty, setIncomingQty] = useState(20);
  const [incomingBuyPriceHT, setIncomingBuyPriceHT] = useState(100);
  const [incomingTVA, setIncomingTVA] = useState<TVARate>(9);
  const [incomingSellPriceTTC, setIncomingSellPriceTTC] = useState(130);

  // New Supplier form
  const [newSupName, setNewSupName] = useState('');
  const [newSupContact, setNewSupContact] = useState('');
  const [newSupPhone, setNewSupPhone] = useState('');
  const [newSupAddress, setNewSupAddress] = useState('');
  const [newSupNif, setNewSupNif] = useState('');
  const [newSupRc, setNewSupRc] = useState('');
  const [newSupCategory, setNewSupCategory] = useState('');

  // BRK-020: supplier edit/delete lifecycle.
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [crudMsg, setCrudMsg] = useState('');
  const openEditSupplier = (sup: Supplier) => {
    setEditingSupplier({ ...sup });
    setCrudMsg('');
  };
  const handleDeleteSupplier = (sup: Supplier) => {
    if (sup.balance_due > 0) {
      setCrudMsg(isAr
        ? 'مستحيل: لا يمكن حذف مورد في ذمته دين قائم'
        : 'Impossible de supprimer un fournisseur avec des dettes en cours');
      return;
    }
    if (!window.confirm(isAr ? `حذف المورد ${sup.name}؟` : `Supprimer ${sup.name} ?`)) return;
    deleteSupplier(sup.id);
    if (selectedSupplier?.id === sup.id) setSelectedSupplier(suppliers.find(s => s.id !== sup.id) ?? suppliers[0]);
    setCrudMsg('');
  };

  const filteredSuppliers = suppliers.filter(s => {
    const q = searchQuery.toLowerCase();
    return (
      s.name.toLowerCase().includes(q) ||
      s.phone.includes(q) ||
      s.category.toLowerCase().includes(q)
    );
  });

  const totalSupplierDebts = suppliers.reduce((sum, s) => sum + (s.balance_due || 0), 0);

  const supplierPurchases = purchases.filter(p => p.supplier_id === selectedSupplier?.id);

  // Owner order 2026-11-03: receipt edit = prefill the reception modal.
  const [editingReceiptId, setEditingReceiptId] = useState<string | null>(null);
  const [receiptError, setReceiptError] = useState('');

  const openEditReceipt = (purchase: PurchaseInvoice) => {
    setReceiptError('');
    setEditingReceiptId(purchase.id);
    setReceptionItems(purchase.items.map(it => ({ ...it })));
    setPaymentMode(purchase.payment_method);
    setAmountPaidInput(String(purchase.amount_paid));
    setReceptionNote(purchase.note ?? '');
    setShowReceptionModal(true);
  };

  const handleDeleteReceipt = (purchase: PurchaseInvoice) => {
    setReceiptError('');
    if (!window.confirm(isAr
      ? `حذف الوصل ${purchase.invoice_number} وعكس أثره على المخزون؟`
      : `Supprimer ${purchase.invoice_number} et annuler son effet stock ?`)) return;
    try {
      deletePurchaseReceipt(purchase.id);
    } catch (e) {
      setReceiptError((e as Error).message);
    }
  };
  // Inline new-product form inside the reception modal (owner request):
  // manual barcode + TVA 9% + epicerie defaults, prices reused from the line.
  const [showNewProduct, setShowNewProduct] = useState(false);
  const [npName, setNpName] = useState('');
  const [npBarcode, setNpBarcode] = useState('');
  const [npTva, setNpTva] = useState<TVARate>(9);
  const [npUnit, setNpUnit] = useState<'PIECE' | 'KG' | 'LITRE'>('PIECE');
  const [npError, setNpError] = useState('');

  const handleCreateAndInsertProduct = () => {
    const name = npName.trim();
    const code = npBarcode.trim();
    if (!name) { setNpError(isAr ? 'اسم المنتج إلزامي' : 'Nom du produit requis'); return; }
    if (!code) { setNpError(isAr ? 'الباركود إلزامي (يدوي)' : 'Code-barres requis (manuel)'); return; }
    if (products.some(p => p.barcode === code)) {
      setNpError(isAr ? 'هذا الباركود موجود مسبقاً' : 'Ce code-barres existe déjà');
      return;
    }
    if (incomingQty <= 0) { setNpError(isAr ? 'الكمية يجب أن تكون > 0' : 'Quantité doit être > 0'); return; }
    const created = addProduct({
      barcode: code, name_fr: name, name_ar: name, category_id: 'epicerie',
      buy_price: incomingBuyPriceHT, sell_price: incomingSellPriceTTC,
      tva_rate: npTva, stock_qty: 0, min_stock_alert: 10, unit: npUnit,
      has_expiry_date: false,
    });
    // M-F2 (ADR-059): line money computed in INTEGER CENTIMES (unit HT ->
    // centimes, x qty, TVA half-up on centimes — the DAL's own formula),
    // converted back to float DZD only for the display/storage fields.
    const lineHtCt = mulCentimesByQty(dzdToCentimes(incomingBuyPriceHT), incomingQty);
    const lineTvaCt = Math.floor((lineHtCt * npTva) / 100 + 0.5);
    const lineHT = centimesToDzd(lineHtCt);
    const lineTTC = centimesToDzd(lineHtCt + lineTvaCt);
    setReceptionItems(prev => [...prev, {
      product_id: created.id, barcode: created.barcode,
      name_fr: created.name_fr, name_ar: created.name_ar,
      quantity: incomingQty, unit: created.unit,
      unit_buy_price_ht: incomingBuyPriceHT, tva_rate: npTva,
      unit_sell_price_ttc: incomingSellPriceTTC,
      total_line_ht: lineHT, total_line_ttc: lineTTC,
    }]);
    setSelectedProductId(created.id);
    setIncomingTVA(npTva);
    setShowNewProduct(false);
    setNpName(''); setNpBarcode(''); setNpTva(9); setNpUnit('PIECE'); setNpError('');
  };

  // Sync selected product defaults in reception modal
  const handleSelectProductChange = (prodId: number) => {
    setSelectedProductId(prodId);
    const prod = products.find(p => p.id === prodId);
    if (prod) {
      setIncomingBuyPriceHT(prod.buy_price);
      setIncomingTVA(prod.tva_rate);
      setIncomingSellPriceTTC(prod.sell_price);
    }
  };

  // P1: pick from the instant-search listbox (closes + mirrors selection).
  const pickReceptionProduct = (prodId: number) => {
    handleSelectProductChange(prodId);
    const prod = products.find(p => p.id === prodId);
    setProductSearch(prod ? (isAr ? prod.name_ar : prod.name_fr) : '');
    setProductListOpen(false);
    setProductHighlight(0);
  };

  const handleAddItemToReception = () => {
    const prod = products.find(p => p.id === selectedProductId);
    if (!prod || incomingQty <= 0) return;

    // M-F2 (ADR-059): centime-exact line math, same formula as the DAL.
    const lineHtCt = mulCentimesByQty(dzdToCentimes(incomingBuyPriceHT), incomingQty);
    const lineTvaCt = Math.floor((lineHtCt * incomingTVA) / 100 + 0.5);
    const lineHT = centimesToDzd(lineHtCt);
    const lineTTC = centimesToDzd(lineHtCt + lineTvaCt);

    const newItem: PurchaseItem = {
      product_id: prod.id,
      barcode: prod.barcode,
      name_fr: prod.name_fr,
      name_ar: prod.name_ar,
      quantity: incomingQty,
      unit: prod.unit,
      unit_buy_price_ht: incomingBuyPriceHT,
      tva_rate: incomingTVA,
      unit_sell_price_ttc: incomingSellPriceTTC,
      total_line_ht: lineHT,
      total_line_ttc: lineTTC,
    };

    setReceptionItems(prev => [...prev, newItem]);
  };

  const handleRemoveReceptionItem = (index: number) => {
    setReceptionItems(prev => prev.filter((_, i) => i !== index));
  };

  const handleOpenReception = (sup: Supplier) => {
    setSelectedSupplier(sup);
    setEditingReceiptId(null);
    setReceiptError('');
    setReceptionItems([]);
    setAmountPaidInput('0');
    setPaymentMode('CREDIT');
    if (products.length > 0) {
      handleSelectProductChange(products[0].id);
    }
    setShowReceptionModal(true);
  };

  const handleConfirmReception = (e: React.FormEvent) => {
    e.preventDefault();
    if (receptionItems.length === 0 || !selectedSupplier) return;

    const paid = parseFloat(amountPaidInput) || 0;
    setReceiptError('');
    try {
      if (editingReceiptId) {
        updatePurchaseReceipt(editingReceiptId, {
          items: receptionItems, note: receptionNote, amountPaid: paid, paymentMethod: paymentMode,
        });
        setEditingReceiptId(null);
      } else {
        recordPurchaseReception(
          selectedSupplier.id,
          receptionItems,
          paymentMode,
          paid,
          receptionNote
        );
      }
    } catch (err) {
      setReceiptError((err as Error).message);
      return;
    }

    setShowReceptionModal(false);
  };

  const handleCreateSupplier = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSupName.trim()) return;
    setAddSupMsg('');

    try {
      const created = addSupplier({
        name: newSupName,
        contact_person: newSupContact || 'Responsable Commercial',
        phone: newSupPhone || '-',
        address: newSupAddress || 'Algérie',
        nif: newSupNif,
        rc: newSupRc,
        category: newSupCategory || 'Alimentation Générale',
      });
      setSelectedSupplier(created);
      setShowAddSupplierModal(false);
    } catch (err) {
      setAddSupMsg((err as Error).message);
      return;
    }

    setNewSupName('');
    setNewSupContact('');
    setNewSupPhone('');
    setNewSupAddress('');
  };

  const handleExecuteSupplierPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSupplier || settleAmount <= 0) return;
    setPaymentError('');

    try {
      await settleSupplierDebt(
        selectedSupplier.id,
        settleAmount,
        settleMethod,
        settleRef,
        isAr ? 'تسديد مستحقات فاتورة توريد' : 'Paiement facture approvisionnement'
      );
    } catch (err) {
      setPaymentError((err as Error).message);
      return;
    }

    setShowPaymentModal(false);
  };

  const receptionTotalHT = receptionItems.reduce((sum, item) => sum + item.total_line_ht, 0);
  const receptionTotalTTC = receptionItems.reduce((sum, item) => sum + item.total_line_ttc, 0);

  return (
    <div className="flex flex-col lg:flex-row h-[calc(100dvh-80px)] bg-[#0b0f17] overflow-hidden">
      {/* Left Column: Suppliers Directory & Global Debt */}
      <div className="w-full lg:w-96 border-e border-[#1e293b] flex flex-col p-3 bg-[#0e141f]">
        {/* Supplier Total Debt Card */}
        <div className="bg-gradient-to-br from-amber-950/60 to-amber-900/30 border border-amber-800/40 rounded-xl p-3.5 mb-3 shadow-inner mkt-debt-summary">
          <div className="flex items-center justify-between text-xs text-amber-300">
            <span className="flex items-center gap-1.5 font-semibold">
              <Truck className="w-4 h-4 text-amber-400" />
              <span>{isAr ? 'إجمالي ديون الموردين (Dettes Fournisseurs):' : 'Total Dettes Fournisseurs:'}</span>
            </span>
          </div>
          <div className="text-2xl font-black font-mono text-amber-200 mt-1" dir="ltr">
            {formatDZD(totalSupplierDebts, false)}
          </div>
          <div className="text-[11px] text-amber-300/80 mt-0.5">
            {suppliers.length} {isAr ? 'موردين معتمدين' : 'fournisseurs référencés'}
          </div>
        </div>

        {/* Search & Add Supplier Button */}
        <div className="flex items-center gap-2 mb-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute inset-y-0 start-3 my-auto text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder={isAr ? 'بحث عن مورد...' : 'Rechercher fournisseur...'}
              className="w-full bg-[#111722] border border-[#233145] rounded-xl ps-9 pe-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:border-amber-500"
            />
          </div>

          <button
            onClick={() => { setShowAddSupplierModal(true); setAddSupMsg(''); }}
            className="p-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl shadow cursor-pointer shrink-0"
            title={isAr ? 'إضافة مورد جديد' : 'Nouveau Fournisseur'}
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        {/* Suppliers List */}
        {crudMsg && (
          <div className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2 mb-2">
            {crudMsg}
          </div>
        )}
        <div className="flex-1 overflow-y-auto space-y-1.5 pe-1">
          {filteredSuppliers.map(sup => {
            const isSelected = selectedSupplier?.id === sup.id;
            return (
              <div
                key={sup.id}
                onClick={() => setSelectedSupplier(sup)}
                className={`p-3 rounded-xl border transition-all cursor-pointer ${
                  isSelected
                    ? 'bg-amber-950/40 border-amber-500 shadow-md mkt-supplier-selected'
                    : 'bg-[#111722] border-[#1e293b] hover:border-slate-600 text-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-white flex-1 min-w-0">{sup.name}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={e => { e.stopPropagation(); openEditSupplier(sup); }}
                      title={isAr ? 'تعديل' : 'Modifier'}
                      className="p-1 rounded text-slate-500 hover:text-sky-300 hover:bg-[#162030] cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={e => { e.stopPropagation(); handleDeleteSupplier(sup); }}
                      title={isAr ? 'حذف' : 'Supprimer'}
                      className="p-1 rounded text-slate-500 hover:text-rose-300 hover:bg-[#162030] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                    <span
                      dir="ltr"
                      className={`text-xs font-bold font-mono px-2 py-0.5 rounded mkt-debt-badge ${
                        sup.balance_due > 0
                          ? 'bg-amber-900/60 text-amber-300 border border-amber-700/50'
                          : 'bg-emerald-900/40 text-emerald-400'
                      }`}
                    >
                      {formatDZD(sup.balance_due)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[11px] text-slate-400 mt-1">
                  <span>{sup.category}</span>
                  <span dir="ltr">{sup.phone}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right Column: Supplier Profile, Inbound Purchases & Direct Stock Feeder */}
      <div className="flex-1 flex flex-col p-4 overflow-y-auto space-y-4">
        {selectedSupplier ? (
          <>
            {/* Supplier Profile Card */}
            <div className="bg-[#111722] border border-[#1e293b] rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-xl">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-xl font-black text-white">{selectedSupplier.name}</h2>
                  <span className="text-xs text-amber-400 font-mono">#{selectedSupplier.id}</span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400 mt-1">
                  <span className="flex items-center gap-1">
                    <Building2 className="w-3.5 h-3.5 text-slate-500" />
                    <span>{selectedSupplier.contact_person}</span>
                  </span>
                  <span className="flex items-center gap-1">
                    <Phone className="w-3.5 h-3.5 text-slate-500" />
                    <span dir="ltr">{selectedSupplier.phone}</span>
                  </span>
                  <span className="flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-slate-500" />
                    <span>{selectedSupplier.address}</span>
                  </span>
                  {selectedSupplier.nif && (
                    <span className="text-[11px] font-mono text-slate-300" dir="ltr">
                      NIF: {selectedSupplier.nif}
                    </span>
                  )}
                </div>
              </div>

              {/* Debt & Action Buttons */}
              <div className="flex items-center gap-3">
                <div className="text-end">
                  <span className="text-[11px] text-slate-400 block">{isAr ? 'مستحقات المورد الحالية:' : 'Dette en Cours:'}</span>
                  <span className="text-2xl font-black font-mono text-amber-400 whitespace-nowrap" dir="ltr">
                    {formatDZD(selectedSupplier.balance_due)}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      setSettleAmount(selectedSupplier.balance_due);
                      setPaymentError('');
                      setShowPaymentModal(true);
                    }}
                    disabled={selectedSupplier.balance_due <= 0}
                    className="px-3.5 py-2.5 bg-[#162030] hover:bg-[#233145] disabled:opacity-40 text-slate-300 rounded-xl text-xs font-semibold flex items-center gap-1.5 border border-[#2b3a4f] cursor-pointer"
                  >
                    <DollarSign className="w-4 h-4 text-emerald-400" />
                    <span>{isAr ? 'تسديد مستحقات' : 'Régler'}</span>
                  </button>

                  <button
                    onClick={() => handleOpenReception(selectedSupplier)}
                    className="px-4 py-2.5 bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white rounded-xl text-xs font-bold shadow-lg shadow-emerald-950/50 flex items-center gap-1.5 cursor-pointer"
                  >
                    <PackagePlus className="w-4 h-4" />
                    <span>{isAr ? 'شراء سلع / إدخال للمخزن' : 'Entrée Marchandises / Stock'}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Inbound Goods Reception History */}
            <div className="bg-[#111722] border border-[#1e293b] rounded-2xl p-4 shadow-xl">
              <div className="flex items-center justify-between mb-3 border-b border-[#1e293b] pb-2">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-emerald-400" />
                  <span>{isAr ? 'سجل وصول السلع وفواتير الشراء للمخزن (Bons de Réception)' : 'Historique des Bons de Réception & Factures Achats'}</span>
                </h3>
                <span className="text-xs text-slate-400">
                  {supplierPurchases.length} {isAr ? 'عملية توريد' : 'réceptions'}
                </span>
              </div>

              {supplierPurchases.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  {isAr ? 'لا توجد فواتير استلام سلع مسجلة لهذا المورد بعد' : 'Aucune réception enregistrée pour ce fournisseur'}
                </div>
              ) : (
                <div className="space-y-3">
                  {supplierPurchases.map(purchase => (
                    <div
                      key={purchase.id}
                      className="bg-[#162030] border border-[#233145] rounded-xl p-3 space-y-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2b3a4f] pb-2">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-amber-300 font-mono text-sm">
                            {purchase.invoice_number}
                          </span>
                          <span className="text-slate-400">
                            {new Date(purchase.date).toLocaleString('fr-FR')}
                          </span>
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#111722] text-slate-300 border border-[#2b3a4f]">
                            {purchase.payment_method}
                          </span>
                        </div>

                        <div className="flex items-center gap-3 font-mono">
                          <span className="text-slate-400">
                            HT: <strong className="text-slate-200" dir="ltr">{formatDZD(purchase.total_ht, false)}</strong>
                          </span>
                          <span className="text-emerald-400 font-bold" dir="ltr">
                            TTC: {formatDZD(purchase.total_ttc, false)}
                          </span>
                          {purchase.amount_due > 0 && (
                            <span className="text-rose-400 font-bold" dir="ltr">
                              Dû: {formatDZD(purchase.amount_due, false)}
                            </span>
                          )}
                          {canEditReceipts && (
                            <span className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditReceipt(purchase)}
                                title={isAr ? 'تعديل الوصل' : 'Modifier le bon'}
                                className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-sky-950/60 text-sky-300 border border-sky-800/60 hover:bg-sky-900/60 cursor-pointer"
                              >
                                {isAr ? 'تعديل' : 'Modifier'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteReceipt(purchase)}
                                title={isAr ? 'حذف الوصل وعكس المخزون' : 'Supprimer le bon'}
                                className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-rose-950/60 text-rose-300 border border-rose-800/60 hover:bg-rose-900/60 cursor-pointer"
                              >
                                {isAr ? 'حذف' : 'Supprimer'}
                              </button>
                            </span>
                          )}
                        </div>
                      </div>

                      {receiptError && (
                        <div className="text-[11px] text-rose-300 bg-rose-950/40 border border-rose-800/50 rounded-lg px-2 py-1">
                          {receiptError}
                        </div>
                      )}

                      {/* Items received into stock */}
                      <div className="overflow-x-auto">
                        <table className="w-full text-start text-[11px]">
                          <thead>
                            <tr className="text-slate-400 font-semibold border-b border-[#233145]">
                              <th className="py-1 text-start">{isAr ? 'السلعة المضافة للمخزن' : 'Article Réceptionné'}</th>
                              <th className="py-1 text-center">{isAr ? 'الكمية المستلمة' : 'Qté Reçue'}</th>
                              <th className="py-1 text-end">{isAr ? 'سعر الشراء (HT)' : 'P.U Achat HT'}</th>
                              <th className="py-1 text-end">{isAr ? 'سعر البيع (TTC)' : 'P.U Vente TTC'}</th>
                              <th className="py-1 text-end">{isAr ? 'الإجمالي TTC' : 'Total TTC'}</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#233145] font-mono text-slate-300">
                            {purchase.items.map((it, idx) => (
                              <tr key={idx}>
                                <td className="py-1.5 font-sans font-medium text-white">
                                  {it.name_fr}
                                </td>
                                <td className="py-1.5 text-center font-bold text-emerald-400" dir="ltr">
                                  +{it.quantity} {it.unit}
                                </td>
                                <td className="py-1.5 text-end text-slate-300" dir="ltr">
                                  {formatDZD(it.unit_buy_price_ht)}
                                </td>
                                <td className="py-1.5 text-end text-amber-300" dir="ltr">
                                  {formatDZD(it.unit_sell_price_ttc)}
                                </td>
                                <td className="py-1.5 text-end font-bold text-slate-100" dir="ltr">
                                  {formatDZD(it.total_line_ttc)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>

      {/* MODAL: Record Inbound Purchase & Update Stock Directly */}
      {showReceptionModal && selectedSupplier && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-sm p-4 overflow-y-auto">
          <div className="bg-[#111722] border border-[#1e293b] rounded-2xl w-full max-w-3xl shadow-2xl overflow-hidden flex flex-col my-auto max-h-[90vh]">
            <div className="p-4 border-b border-[#1e293b] flex justify-between items-center bg-[#0b0f17]">
              <div className="flex items-center gap-2">
                <PackagePlus className="w-5 h-5 text-emerald-400" />
                <div>
                  <h3 className="text-sm font-bold text-white">
                    {editingReceiptId
                      ? (isAr ? 'تعديل وصل الاستلام (يُعاد حساب المخزون وPMP)' : 'Modification du bon (stock & PMP recalculés)')
                      : (isAr ? 'استلام سلع جديدة وإضافتها للمخزن مع احتساب PMP' : 'Bon de Réception Fournisseur (Entrée Stock & PMP)')}
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    {selectedSupplier.name}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowReceptionModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-4">
              {/* Product Inbound Adder Line */}
              <div className="bg-[#162030] border border-[#2b3a4f] rounded-xl p-3.5 space-y-3">
                <span className="text-xs font-bold text-amber-400 block">
                  {isAr ? 'اختر سلعة لإضافتها للمخزن:' : 'Ajouter un article à la réception:'}
                </span>

                <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5">
                  <div className="md:col-span-2">
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[10px] text-slate-400 block">
                        {isAr ? 'المنتج:' : 'Produit:'}
                      </label>
                      <button
                        type="button"
                        onClick={() => { setShowNewProduct(v => !v); setNpError(''); }}
                        className="text-[10px] font-bold text-emerald-400 hover:text-emerald-300 cursor-pointer"
                      >
                        {showNewProduct
                          ? (isAr ? 'إخفاء −' : 'Masquer −')
                          : (isAr ? '+ منتج جديد' : '+ Nouveau produit')}
                      </button>
                    </div>
                    <div className="relative">
                      <Search className="absolute start-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500 pointer-events-none" />
                      <input
                        value={productSearch}
                        onChange={e => { setProductSearch(e.target.value); setProductListOpen(true); setProductHighlight(0); }}
                        onFocus={() => setProductListOpen(true)}
                        onBlur={() => setTimeout(() => setProductListOpen(false), 120)}
                        onKeyDown={e => {
                          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                            e.preventDefault();
                            setProductListOpen(true);
                            setProductHighlight(h => {
                              const n = filteredReceptionProducts.length;
                              if (n === 0) return 0;
                              return e.key === 'ArrowDown' ? (h + 1) % n : (h - 1 + n) % n;
                            });
                          } else if (e.key === 'Enter') {
                            e.preventDefault();
                            const p = filteredReceptionProducts[productHighlight];
                            if (p) pickReceptionProduct(p.id);
                          } else if (e.key === 'Escape') {
                            setProductListOpen(false);
                          }
                        }}
                        placeholder={products.find(p => p.id === selectedProductId)?.name_fr ?? (isAr ? 'ابحث باسم المنتج أو الباركود…' : 'Chercher produit / code-barres…')}
                        aria-label={isAr ? 'بحث فوري عن منتج' : 'Recherche instantanée produit'}
                        className="w-full bg-[#111722] border border-[#2b3a4f] rounded-lg ps-8 pe-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                      />
                      {productListOpen && filteredReceptionProducts.length > 0 && (
                        <ul role="listbox" aria-label={isAr ? 'نتائج المنتجات' : 'Résultats produits'} className="absolute z-30 mt-1 w-full max-h-56 overflow-y-auto bg-[#0d1420] border border-[#2b3a4f] rounded-lg shadow-2xl py-1">
                          {filteredReceptionProducts.map((p, i) => (
                            <li key={p.id} role="option" aria-selected={p.id === selectedProductId}>
                              <button
                                type="button"
                                onMouseDown={ev => { ev.preventDefault(); pickReceptionProduct(p.id); }}
                                onMouseEnter={() => setProductHighlight(i)}
                                className={`w-full text-start px-2.5 py-1.5 text-xs flex items-center justify-between gap-2 cursor-pointer ${i === productHighlight ? 'bg-emerald-600/25 text-white' : 'text-slate-200'}`}
                              >
                                <span className="truncate">{isAr ? p.name_ar : p.name_fr} <span className="text-slate-500 font-mono" dir="ltr">{p.barcode}</span></span>
                                <span className="shrink-0 text-slate-400 font-mono" dir="ltr">St:{p.stock_qty} · {p.buy_price}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] text-slate-400 block mb-1">
                      {isAr ? 'الكمية المستلمة:' : 'Qté Reçue:'}
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.1"
                      value={incomingQty}
                      onChange={e => setIncomingQty(parseFloat(e.target.value) || 0)}
                      className="w-full bg-[#111722] border border-[#2b3a4f] rounded-lg px-2 py-1.5 text-xs text-white font-mono font-bold text-emerald-400"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] text-slate-400 block mb-1">
                      {isAr ? 'سعر الشراء HT:' : 'P.U Achat HT:'}
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={incomingBuyPriceHT}
                      onChange={e => setIncomingBuyPriceHT(parseFloat(e.target.value) || 0)}
                      className="w-full bg-[#111722] border border-[#2b3a4f] rounded-lg px-2 py-1.5 text-xs text-white font-mono"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] text-slate-400 block mb-1">
                      {isAr ? 'سعر البيع TTC:' : 'P.U Vente TTC:'}
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={incomingSellPriceTTC}
                      onChange={e => setIncomingSellPriceTTC(parseFloat(e.target.value) || 0)}
                      className="w-full bg-[#111722] border border-[#2b3a4f] rounded-lg px-2 py-1.5 text-xs text-white font-mono font-bold text-amber-300"
                    />
                  </div>
                </div>

                {/* Live PMP Calculation Preview */}
                {(() => {
                  const currentProd = products.find(p => p.id === selectedProductId);
                  if (!currentProd) return null;
                  const futurePMP = calculateNewPMP(
                    currentProd.stock_qty,
                    currentProd.buy_price,
                    incomingQty,
                    incomingBuyPriceHT
                  );
                  return (
                    <div className="bg-[#111722] p-2 rounded-lg text-[11px] text-slate-300 flex flex-wrap items-center justify-between border border-[#1e293b]">
                      <div>
                        {isAr ? 'المخزون الحالي:' : 'Stock Actuel:'}{' '}
                        <strong>{currentProd.stock_qty}</strong> • PMP {isAr ? 'الحالي:' : 'Actuel:'}{' '}
                        <strong dir="ltr">{formatDZD(currentProd.buy_price, false)}</strong>
                      </div>
                      <div className="text-emerald-400 flex items-center gap-1 font-semibold">
                        <span>{isAr ? 'المخزون بعد الإدخال:' : 'Nouveau Stock:'} {currentProd.stock_qty + incomingQty}</span>
                        <span>•</span>
                        <span>Nouveau PMP: <strong dir="ltr">{formatDZD(futurePMP, false)}</strong></span>
                      </div>
                    </div>
                  );
                })()}

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleAddItemToReception}
                    className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{isAr ? 'إدراج السلعة في وصل الاستلام' : 'Insérer dans le Bon'}</span>
                  </button>
                </div>

                {/* Inline new-product form: manual barcode + TVA 9% + epicerie */}
                {showNewProduct && (
                  <div className="bg-[#0b0f17] border border-emerald-900/50 rounded-xl p-3 space-y-2.5">
                    <div className="text-[11px] font-bold text-emerald-300">
                      {isAr ? 'منتج جديد — سيُنشأ ويُدرج في الوصل مباشرة' : 'Nouveau produit — créé puis inséré dans le bon'}
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                      <div className="md:col-span-2">
                        <label className="text-[10px] text-slate-400 block mb-1">
                          {isAr ? 'اسم المنتج *' : 'Nom *'}
                        </label>
                        <input
                          type="text"
                          value={npName}
                          onChange={e => setNpName(e.target.value)}
                          placeholder={isAr ? 'مثال: سكر 1كغ' : 'Ex: SUCRE 1KG'}
                          className="w-full bg-[#111722] border border-[#2b3a4f] rounded-lg px-2 py-1.5 text-xs text-white placeholder:text-slate-600 outline-none focus:border-emerald-500"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-slate-400 block mb-1">
                          {isAr ? 'الباركود (يدوي) *' : 'Code-barres (manuel) *'}
                        </label>
                        <input
                          type="text"
                          value={npBarcode}
                          onChange={e => setNpBarcode(e.target.value)}
                          placeholder="613000000001"
                          dir="ltr"
                          className="w-full bg-[#111722] border border-[#2b3a4f] rounded-lg px-2 py-1.5 text-xs text-white font-mono placeholder:text-slate-600 outline-none focus:border-emerald-500"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-1">TVA</label>
                          <select
                            value={npTva}
                            onChange={e => setNpTva(parseInt(e.target.value, 10) as TVARate)}
                            className="w-full bg-[#111722] border border-[#2b3a4f] rounded-lg px-2 py-1.5 text-xs text-white"
                          >
                            <option value={0}>0%</option>
                            <option value={9}>9%</option>
                            <option value={19}>19%</option>
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-1">
                            {isAr ? 'الوحدة' : 'Unité'}
                          </label>
                          <select
                            value={npUnit}
                            onChange={e => setNpUnit(e.target.value as 'PIECE' | 'KG' | 'LITRE')}
                            className="w-full bg-[#111722] border border-[#2b3a4f] rounded-lg px-2 py-1.5 text-xs text-white"
                          >
                            <option value="PIECE">PIECE</option>
                            <option value="KG">KG</option>
                            <option value="LITRE">LITRE</option>
                          </select>
                        </div>
                      </div>
                    </div>
                    {npError && <div className="text-[11px] text-rose-300">{npError}</div>}
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={handleCreateAndInsertProduct}
                        className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold cursor-pointer"
                      >
                        {isAr ? 'إنشاء وإدراج في الوصل' : 'Créer + insérer'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Items in Current Voucher */}
              <div className="border border-[#1e293b] rounded-xl overflow-hidden">
                <table className="w-full text-start text-xs border-collapse">
                  <thead className="bg-[#0b0f17] text-slate-400 text-[10px] font-semibold border-b border-[#1e293b]">
                    <tr>
                      <th className="py-2 px-3 text-start">{isAr ? 'السلعة' : 'Désignation'}</th>
                      <th className="py-2 px-3 text-center">{isAr ? 'الكمية' : 'Quantité'}</th>
                      <th className="py-2 px-3 text-end">{isAr ? 'سعر الشراء HT' : 'P.U Achat HT'}</th>
                      <th className="py-2 px-3 text-end">{isAr ? 'سعر البيع TTC' : 'P.U Vente TTC'}</th>
                      <th className="py-2 px-3 text-end">{isAr ? 'المجموع TTC' : 'Total TTC'}</th>
                      <th className="py-2 px-3 text-center"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#162030] text-slate-300 font-mono">
                    {receptionItems.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-slate-500 font-sans">
                          {isAr ? 'لم تتم إضافة أي سلعة بعد' : 'Aucun article ajouté au bon'}
                        </td>
                      </tr>
                    ) : (
                      receptionItems.map((item, idx) => (
                        <tr key={idx}>
                          <td className="py-2 px-3 font-sans font-medium text-white">{item.name_fr}</td>
                          <td className="py-2 px-3 text-center text-emerald-400 font-bold">
                            +{item.quantity} {item.unit}
                          </td>
                          <td className="py-2 px-3 text-end">{formatDZD(item.unit_buy_price_ht, false)}</td>
                          <td className="py-2 px-3 text-end text-amber-300">{formatDZD(item.unit_sell_price_ttc, false)}</td>
                          <td className="py-2 px-3 text-end font-bold text-white">{formatDZD(item.total_line_ttc, false)}</td>
                          <td className="py-2 px-3 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemoveReceptionItem(idx)}
                              className="text-slate-500 hover:text-rose-400"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {/* Payment Details */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-[#0b0f17] p-3.5 rounded-xl border border-[#1e293b]">
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-slate-300 block">
                    {isAr ? 'طريقة تسوية فاتورة المورد:' : 'Règlement Fournisseur:'}
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setPaymentMode('CREDIT');
                        setAmountPaidInput('0');
                      }}
                      className={`p-2 rounded-lg border text-xs font-bold text-center ${
                        paymentMode === 'CREDIT'
                          ? 'bg-amber-950/80 border-amber-500 text-amber-200'
                          : 'bg-[#162030] border-[#2b3a4f] text-slate-400'
                      }`}
                    >
                      {isAr ? 'بالدَّيْن (Crédit)' : 'À Crédit (Dette)'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPaymentMode('ESPECES');
                        setAmountPaidInput(receptionTotalTTC.toString());
                      }}
                      className={`p-2 rounded-lg border text-xs font-bold text-center ${
                        paymentMode === 'ESPECES'
                          ? 'bg-emerald-950/80 border-emerald-500 text-emerald-200'
                          : 'bg-[#162030] border-[#2b3a4f] text-slate-400'
                      }`}
                    >
                      {isAr ? 'نقداً (Comptant)' : 'Comptant'}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5 font-mono text-xs">
                  <div className="flex justify-between text-slate-400">
                    <span>Total HT:</span>
                    <span dir="ltr">{formatDZD(receptionTotalHT)}</span>
                  </div>
                  <div className="flex justify-between text-base font-black text-emerald-400 border-t border-[#1e293b] pt-1">
                    <span>Total TTC:</span>
                    <span dir="ltr">{formatDZD(receptionTotalTTC, false)}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="p-4 bg-[#0b0f17] border-t border-[#1e293b] flex justify-between items-center">
              <span className="text-[11px] text-emerald-400">
                {isAr
                  ? 'عند التأكيد: تُضاف الكميات مباشرة للمخزن ويُعاد حساب PMP تلقائياً'
                  : 'Mise à jour immédiate du stock et recalcul automatique du PMP'}
              </span>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowReceptionModal(false)}
                  className="px-4 py-2 bg-[#162030] text-slate-300 rounded-xl text-xs"
                >
                  {isAr ? 'إلغاء' : 'Annuler'}
                </button>
                <button
                  type="button"
                  onClick={handleConfirmReception}
                  disabled={receptionItems.length === 0}
                  className="px-6 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white rounded-xl text-xs font-bold shadow-lg shadow-emerald-950/40 cursor-pointer"
                >
                  {isAr ? 'تأكيد الاستلام وتحديث المخزن' : 'Valider & Entrer en Stock'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* BRK-020 MODAL: Edit Supplier */}
      {editingSupplier && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="bg-[#111722] border border-[#1e293b] rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="p-4 border-b border-[#1e293b] flex justify-between items-center bg-[#0b0f17]">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Pencil className="w-4 h-4 text-sky-400" />
                <span>{isAr ? 'تعديل المورد' : 'Modifier Fournisseur'}</span>
              </h3>
              <button onClick={() => setEditingSupplier(null)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={e => {
                e.preventDefault();
                if (!editingSupplier.name.trim()) return;
                try {
                  updateSupplier(editingSupplier.id, {
                    name: editingSupplier.name,
                    contact_person: editingSupplier.contact_person,
                    phone: editingSupplier.phone,
                    address: editingSupplier.address,
                    nif: editingSupplier.nif,
                    rc: editingSupplier.rc,
                    category: editingSupplier.category,
                  });
                } catch (err) {
                  setCrudMsg((err as Error).message);
                  return;
                }
                setSelectedSupplier({ ...editingSupplier });
                setEditingSupplier(null);
              }}
              className="p-4 space-y-3"
            >
              <div>
                <label className="text-xs font-semibold text-slate-300 block mb-1">
                  {isAr ? 'اسم الشركة الموردة:' : 'Raison Sociale:'} *
                </label>
                <input
                  type="text" required
                  value={editingSupplier.name}
                  onChange={e => setEditingSupplier({ ...editingSupplier, name: e.target.value })}
                  className="w-full bg-[#162030] border border-[#2b3a4f] rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-amber-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-300 block mb-1">{isAr ? 'الهاتف:' : 'Téléphone:'}</label>
                  <input
                    type="tel"
                    value={editingSupplier.phone}
                    onChange={e => setEditingSupplier({ ...editingSupplier, phone: e.target.value })}
                    className="w-full bg-[#162030] border border-[#2b3a4f] rounded-lg px-3 py-2 text-xs text-white outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-300 block mb-1">NIF:</label>
                  <input
                    type="text"
                    value={editingSupplier.nif ?? ''}
                    onChange={e => setEditingSupplier({ ...editingSupplier, nif: e.target.value })}
                    className="w-full bg-[#162030] border border-[#2b3a4f] rounded-lg px-3 py-2 text-xs text-white outline-none font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-300 block mb-1">{isAr ? 'العنوان:' : 'Adresse:'}</label>
                <input
                  type="text"
                  value={editingSupplier.address}
                  onChange={e => setEditingSupplier({ ...editingSupplier, address: e.target.value })}
                  className="w-full bg-[#162030] border border-[#2b3a4f] rounded-lg px-3 py-2 text-xs text-white outline-none"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button type="button" onClick={() => setEditingSupplier(null)} className="px-4 py-2 bg-[#162030] text-slate-300 rounded-lg text-xs">
                  {isAr ? 'إلغاء' : 'Annuler'}
                </button>
                <button type="submit" className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-xs font-bold">
                  {isAr ? 'حفظ' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Add New Supplier */}
      {showAddSupplierModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="bg-[#111722] border border-[#1e293b] rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="p-4 border-b border-[#1e293b] flex justify-between items-center bg-[#0b0f17]">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Truck className="w-4 h-4 text-amber-400" />
                <span>{isAr ? 'إضافة مورد جديد' : 'Nouveau Fournisseur'}</span>
              </h3>
              <button
                onClick={() => setShowAddSupplierModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSupplier} className="p-4 space-y-3">
              <div>
                <label className="text-xs font-semibold text-slate-300 block mb-1">
                  {isAr ? 'اسم الشركة الموردة:' : 'Raison Sociale Fournisseur:'} *
                </label>
                <input
                  type="text"
                  required
                  value={newSupName}
                  onChange={e => setNewSupName(e.target.value)}
                  placeholder="Ex: SARL AGRO DISTRIB"
                  className="w-full bg-[#162030] border border-[#2b3a4f] rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-amber-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-300 block mb-1">
                    {isAr ? 'الشخص المسؤول:' : 'Contact:'}
                  </label>
                  <input
                    type="text"
                    value={newSupContact}
                    onChange={e => setNewSupContact(e.target.value)}
                    placeholder="M. Mohamed"
                    className="w-full bg-[#162030] border border-[#2b3a4f] rounded-lg px-3 py-2 text-xs text-white outline-none"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-300 block mb-1">
                    {isAr ? 'الهاتف:' : 'Téléphone:'}
                  </label>
                  <input
                    type="tel"
                    value={newSupPhone}
                    onChange={e => setNewSupPhone(e.target.value)}
                    placeholder="034 XX XX XX"
                    className="w-full bg-[#162030] border border-[#2b3a4f] rounded-lg px-3 py-2 text-xs text-white outline-none font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300 block mb-1">
                  {isAr ? 'النشاط / الفئة:' : 'Catégorie de Produits:'}
                </label>
                <input
                  type="text"
                  value={newSupCategory}
                  onChange={e => setNewSupCategory(e.target.value)}
                  placeholder="Ex: Huiles, Produits Laitiers..."
                  className="w-full bg-[#162030] border border-[#2b3a4f] rounded-lg px-3 py-2 text-xs text-white outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-300 block mb-1">
                    NIF (15 chiffres):
                  </label>
                  <input
                    type="text"
                    value={newSupNif}
                    onChange={e => setNewSupNif(e.target.value)}
                    placeholder="00021600..."
                    className="w-full bg-[#162030] border border-[#2b3a4f] rounded-lg px-3 py-2 text-xs text-white outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-300 block mb-1">
                    RC:
                  </label>
                  <input
                    type="text"
                    value={newSupRc}
                    onChange={e => setNewSupRc(e.target.value)}
                    placeholder="16/00-..."
                    className="w-full bg-[#162030] border border-[#2b3a4f] rounded-lg px-3 py-2 text-xs text-white outline-none font-mono"
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                {addSupMsg && <span className="text-[11px] text-rose-300 self-center me-auto">{addSupMsg}</span>}
                <button
                  type="button"
                  onClick={() => setShowAddSupplierModal(false)}
                  className="px-4 py-2 bg-[#162030] text-slate-300 rounded-lg text-xs"
                >
                  {isAr ? 'إلغاء' : 'Annuler'}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-lg text-xs font-bold"
                >
                  {isAr ? 'حفظ المورد' : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Settle Supplier Debt */}
      {showPaymentModal && selectedSupplier && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="bg-[#111722] border border-[#1e293b] rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="p-4 border-b border-[#1e293b] flex justify-between items-center bg-[#0b0f17]">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-emerald-400" />
                <span>{isAr ? 'تسديد مستحقات للمورد' : 'Règlement Fournisseur'}</span>
              </h3>
              <button
                onClick={() => setShowPaymentModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleExecuteSupplierPayment} className="p-4 space-y-3">
              <div>
                <span className="text-xs text-slate-400">{isAr ? 'المورد:' : 'Fournisseur:'}</span>
                <div className="text-sm font-bold text-white mt-0.5">{selectedSupplier.name}</div>
                <div className="text-xs text-amber-400 mt-0.5">
                  {isAr ? 'إجمالي الدين المستحق للمورد:' : 'Solde dû:'}{' '}
                  <strong dir="ltr">{formatDZD(selectedSupplier.balance_due, false)}</strong>
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300 block mb-1">
                  {isAr ? 'المبلغ المسدد (دينار جزائري):' : 'Montant à Régler (DZD):'}
                </label>
                <input
                  type="number"
                  required
                  min="1"
                  max={selectedSupplier.balance_due}
                  value={settleAmount}
                  onChange={e => setSettleAmount(parseFloat(e.target.value) || 0)}
                  className="w-full bg-[#162030] border border-[#2b3a4f] rounded-xl px-3 py-2 text-white font-mono text-lg font-bold outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300 block mb-1">
                  {isAr ? 'طريقة الدفع:' : 'Mode de Paiement:'}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setSettleMethod('CHEQUE')}
                    className={`py-2 rounded-lg border text-xs font-bold text-center ${
                      settleMethod === 'CHEQUE'
                        ? 'bg-emerald-950/80 border-emerald-500 text-white'
                        : 'bg-[#162030] border-[#2b3a4f] text-slate-400'
                    }`}
                  >
                    Chèque
                  </button>
                  <button
                    type="button"
                    onClick={() => setSettleMethod('VIREMENT')}
                    className={`py-2 rounded-lg border text-xs font-bold text-center ${
                      settleMethod === 'VIREMENT'
                        ? 'bg-emerald-950/80 border-emerald-500 text-white'
                        : 'bg-[#162030] border-[#2b3a4f] text-slate-400'
                    }`}
                  >
                    Virement
                  </button>
                  <button
                    type="button"
                    onClick={() => setSettleMethod('ESPECES')}
                    className={`py-2 rounded-lg border text-xs font-bold text-center ${
                      settleMethod === 'ESPECES'
                        ? 'bg-emerald-950/80 border-emerald-500 text-white'
                        : 'bg-[#162030] border-[#2b3a4f] text-slate-400'
                    }`}
                  >
                    Espèces
                  </button>
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-300 block mb-1">
                  {isAr ? 'رقم الشيك أو الحوالة:' : 'N° Chèque / Référence:'}
                </label>
                <input
                  type="text"
                  value={settleRef}
                  onChange={e => setSettleRef(e.target.value)}
                  placeholder="CHQ-982341..."
                  className="w-full bg-[#162030] border border-[#2b3a4f] rounded-lg px-3 py-2 text-xs text-white outline-none font-mono"
                />
              </div>

              <div className="pt-2 flex justify-end gap-2">
                {paymentError && <span className="text-[11px] text-rose-300 self-center me-auto">{paymentError}</span>}
                <button
                  type="button"
                  onClick={() => setShowPaymentModal(false)}
                  className="px-4 py-2 bg-[#162030] text-slate-300 rounded-lg text-xs"
                >
                  {isAr ? 'إلغاء' : 'Annuler'}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold"
                >
                  {isAr ? 'تأكيد التسديد' : 'Confirmer Règlement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
