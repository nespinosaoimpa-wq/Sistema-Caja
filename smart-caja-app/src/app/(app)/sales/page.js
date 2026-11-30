'use client'

import { useState, useEffect, useCallback } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useAuth } from '@/lib/hooks/useAuth'
import { useToast } from '@/lib/hooks/useToast'
import { formatCurrency, formatDateTime, PAYMENT_METHOD_LABELS, getPaymentMethodLabel } from '@/lib/utils/formatters'
import { Receipt, Download, Search, Inbox, RefreshCw, Edit, Plus, Trash2, Check, X, Zap } from 'lucide-react'

const PAGE_SIZE = 20

export default function SalesPage() {
  const { tenant, profile } = useAuth()
  const toast = useToast()
  const supabase = createClient()
  const [sales, setSales] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(true)
  const [searchTerm, setSearchTerm] = useState('')
  const [dateFilter, setDateFilter] = useState('all') // all, today, this_week, this_month
  const [paymentFilter, setPaymentFilter] = useState('all')
  const [quickSaleFilter, setQuickSaleFilter] = useState('all') // 'all' | 'pending_detail'

  // Branch states
  const [branches, setBranches] = useState([])
  const [branchFilter, setBranchFilter] = useState('all')

  const loadSales = useCallback(async (reset = false) => {
    if (reset) {
      setLoading(true)
      setSales([])
    } else {
      setLoadingMore(true)
    }

    const from = reset ? 0 : sales.length
    const to = from + PAGE_SIZE - 1

    const { data, error } = await supabase
      .from('sales')
      .select(`
        *,
        profiles:user_id(full_name),
        sale_items(*),
        online_orders:online_order_id(order_number, source),
        branches:branch_id(name)
      `)
      .eq('tenant_id', tenant.id)
      .order('created_at', { ascending: false })
      .range(from, to)

    if (!error && data) {
      setSales(prev => reset ? data : [...prev, ...data])
      setHasMore(data.length === PAGE_SIZE)
    }

    setLoading(false)
    setLoadingMore(false)
  }, [sales.length, supabase, tenant])

  useEffect(() => {
    if (tenant?.id) {
      const timer = setTimeout(() => {
        loadSales(true)
      }, 0)
      return () => clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenant?.id])

  useEffect(() => {
    if (tenant?.id && tenant.subscription_plan === 'enterprise') {
      supabase
        .from('branches')
        .select('*')
        .eq('tenant_id', tenant.id)
        .eq('is_active', true)
        .order('name')
        .then(({ data }) => {
          if (data) setBranches(data)
        })
    }
  }, [tenant, supabase])

  // Lock branch filter for cashiers with fixed branch
  useEffect(() => {
    if (profile?.branch_id) {
      setBranchFilter(profile.branch_id)
    }
  }, [profile])

  // Filters
  const filteredSales = sales.filter(sale => {
    // Search by ticket number
    const matchesSearch = !searchTerm || sale.ticket_number?.includes(searchTerm)
    
    // Payment filter
    const matchesPayment = paymentFilter === 'all' || sale.payment_method === paymentFilter
    
    // Date filter — use fresh Date objects to avoid mutation
    let matchesDate = true
    if (dateFilter !== 'all') {
      const saleDate = new Date(sale.created_at)
      const now = new Date()
      if (dateFilter === 'today') {
        matchesDate = saleDate.toDateString() === now.toDateString()
      } else if (dateFilter === 'this_week') {
        const weekAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7)
        matchesDate = saleDate >= weekAgo
      } else if (dateFilter === 'this_month') {
        matchesDate = saleDate.getMonth() === now.getMonth() && saleDate.getFullYear() === now.getFullYear()
      }
    }

    // Branch filter
    let matchesBranch = true
    if (profile?.branch_id) {
      matchesBranch = sale.branch_id === profile.branch_id
    } else if (tenant?.subscription_plan === 'enterprise' && branchFilter !== 'all') {
      if (branchFilter === 'central') {
        matchesBranch = !sale.branch_id
      } else {
        matchesBranch = sale.branch_id === branchFilter
      }
    }
    
    // Quick sale filter
    const isPendingDetail = (sale.payment_details?.is_quick_sale || (sale.sale_items?.length || 0) === 0) && (!sale.sale_items || sale.sale_items.length === 0)
    const matchesQuickFilter = quickSaleFilter === 'all' || isPendingDetail

    return matchesSearch && matchesPayment && matchesDate && matchesBranch && matchesQuickFilter
  })

  const [selectedSale, setSelectedSale] = useState(null)

  // Ticket Item Editor states (detallar productos en ventas rápidas o editar ticket)
  const [editingSale, setEditingSale] = useState(null)
  const [editingItems, setEditingItems] = useState([])
  const [editorProducts, setEditorProducts] = useState([])
  const [editorProductsLoaded, setEditorProductsLoaded] = useState(false)
  const [editorSearch, setEditorSearch] = useState('')
  const [deductStockOnEdit, setDeductStockOnEdit] = useState(true)
  const [updateTotalOnEdit, setUpdateTotalOnEdit] = useState(false)
  const [savingEditedSale, setSavingEditedSale] = useState(false)

  const openEditItemsModal = async (sale) => {
    setEditingSale(sale)
    setEditingItems((sale.sale_items || []).map(item => ({
      product_id: item.product_id,
      product_name: item.product_name,
      quantity: Number(item.quantity) || 1,
      unit_price: Number(item.unit_price) || 0,
      cost_price: Number(item.cost_price) || 0,
      subtotal: Number(item.subtotal) || 0,
      variant_id: item.variant_id || null
    })))
    setEditorSearch('')
    setDeductStockOnEdit(true)
    setUpdateTotalOnEdit(false)

    if (!editorProductsLoaded && tenant?.id) {
      const { data } = await supabase
        .from('products')
        .select('id, name, sale_price, cost_price, stock_quantity, control_stock, barcode, reference_code, unit_type')
        .eq('tenant_id', tenant.id)
        .eq('is_active', true)
        .order('name')
      if (data) {
        setEditorProducts(data)
        setEditorProductsLoaded(true)
      }
    }
  }

  const addProductToEditor = (product) => {
    setEditingItems(prev => {
      const idx = prev.findIndex(i => i.product_id === product.id && !i.variant_id)
      if (idx >= 0) {
        return prev.map((item, i) => {
          if (i !== idx) return item
          const newQty = Number(item.quantity) + 1
          return { ...item, quantity: newQty, subtotal: newQty * item.unit_price }
        })
      }
      return [...prev, {
        product_id: product.id,
        product_name: product.name,
        quantity: 1,
        unit_price: Number(product.sale_price) || 0,
        cost_price: Number(product.cost_price) || 0,
        subtotal: Number(product.sale_price) || 0,
        variant_id: null
      }]
    })
    setEditorSearch('')
  }

  const updateEditorItemQty = (index, rawVal) => {
    const cleaned = String(rawVal).replace(',', '.')
    const qty = parseFloat(cleaned)
    setEditingItems(prev => prev.map((item, i) => {
      if (i !== index) return item
      const safeQty = isNaN(qty) || qty < 0 ? 0 : qty
      return { ...item, quantity: safeQty, subtotal: safeQty * item.unit_price }
    }))
  }

  const removeEditorItem = (index) => {
    setEditingItems(prev => prev.filter((_, i) => i !== index))
  }

  const editedItemsTotal = editingItems.reduce((sum, item) => sum + (Number(item.subtotal) || 0), 0)

  const handleSaveEditedItems = async () => {
    if (!editingSale || savingEditedSale) return
    const validItems = editingItems.filter(i => Number(i.quantity) > 0)

    setSavingEditedSale(true)
    try {
      // 1. Replace sale_items for this sale
      const { error: delError } = await supabase
        .from('sale_items')
        .delete()
        .eq('sale_id', editingSale.id)
        .eq('tenant_id', tenant.id)
      if (delError) throw delError

      let insertedItems = []
      if (validItems.length > 0) {
        const rowsToInsert = validItems.map(item => ({
          sale_id: editingSale.id,
          tenant_id: tenant.id,
          product_id: item.product_id,
          product_name: item.product_name,
          quantity: Number(item.quantity),
          unit_price: Number(item.unit_price),
          cost_price: Number(item.cost_price) || 0,
          subtotal: Number(item.quantity) * Number(item.unit_price),
          variant_id: item.variant_id || null
        }))
        const { data: insData, error: insError } = await supabase
          .from('sale_items')
          .insert(rowsToInsert)
          .select()
        if (insError) throw insError
        insertedItems = insData || rowsToInsert
      }

      // 2. Optionally adjust inventory stock based on net quantity delta
      if (deductStockOnEdit) {
        const oldQtyByProd = {}
        ;(editingSale.sale_items || []).forEach(oi => {
          if (oi.product_id) {
            oldQtyByProd[oi.product_id] = (oldQtyByProd[oi.product_id] || 0) + (Number(oi.quantity) || 0)
          }
        })
        const newQtyByProd = {}
        validItems.forEach(ni => {
          if (ni.product_id) {
            newQtyByProd[ni.product_id] = (newQtyByProd[ni.product_id] || 0) + (Number(ni.quantity) || 0)
          }
        })
        const allProdIds = new Set([...Object.keys(oldQtyByProd), ...Object.keys(newQtyByProd)])
        for (const pid of allProdIds) {
          const delta = (newQtyByProd[pid] || 0) - (oldQtyByProd[pid] || 0)
          if (delta === 0) continue
          const prod = editorProducts.find(p => p.id === pid)
          if (prod && prod.control_stock !== false) {
            const nextStock = Math.max(0, (Number(prod.stock_quantity) || 0) - delta)
            await supabase
              .from('products')
              .update({ stock_quantity: nextStock })
              .eq('id', pid)
              .eq('tenant_id', tenant.id)
            setEditorProducts(prev => prev.map(p => p.id === pid ? { ...p, stock_quantity: nextStock } : p))
          }
        }
      }

      // 3. Update sales metadata (and total if requested)
      const updatedPaymentDetails = {
        ...(editingSale.payment_details || {}),
        is_quick_sale_detailed: validItems.length > 0
      }
      const saleUpdate = { payment_details: updatedPaymentDetails }
      if (updateTotalOnEdit) {
        saleUpdate.total = editedItemsTotal
        saleUpdate.subtotal = editedItemsTotal
      }

      const { error: updError } = await supabase
        .from('sales')
        .update(saleUpdate)
        .eq('id', editingSale.id)
        .eq('tenant_id', tenant.id)
      if (updError) throw updError

      const updatedSaleObj = {
        ...editingSale,
        ...saleUpdate,
        sale_items: insertedItems
      }
      setSales(prev => prev.map(s => s.id === editingSale.id ? updatedSaleObj : s))
      setSelectedSale(updatedSaleObj)
      setEditingSale(null)
      toast.success('Productos del ticket actualizados')
    } catch (err) {
      toast.error(err?.message || 'Error al guardar el detalle del ticket')
    } finally {
      setSavingEditedSale(false)
    }
  }

  const printTicket = (sale) => {
    setSelectedSale(sale)
  }

  const handlePrintReceipt = (sale) => {
    if (!sale) return
    const now = new Date(sale.created_at)
    const dateStr = formatDateTime(now)
    const itemsHTML = (sale.sale_items || []).map(item => {
      return `<tr>
        <td style="text-align:left;padding:2px 0;">${item.product_name}</td>
        <td style="text-align:center;padding:2px 0;">${item.quantity} u</td>
        <td style="text-align:right;padding:2px 0;">${formatCurrency(item.unit_price)}</td>
        <td style="text-align:right;padding:2px 0;">${formatCurrency(item.subtotal)}</td>
      </tr>`
    }).join('')

    // Exchange/return section for reprint
    let exchangePrintHTML = ''
    const exchItems = sale.exchange_items || []
    if (exchItems.length > 0) {
      const exchangeRowsHTML = exchItems.map(ei => {
        const subtotal = (ei.quantity || ei.qty || 0) * (ei.unit_price || 0)
        return `<tr>
          <td style="text-align:left;padding:2px 0;">${ei.product_name}</td>
          <td style="text-align:center;padding:2px 0;">${ei.quantity || ei.qty}</td>
          <td style="text-align:right;padding:2px 0;">${formatCurrency(ei.unit_price)}</td>
          <td style="text-align:right;padding:2px 0;color:#c00;">-${formatCurrency(subtotal)}</td>
        </tr>`
      }).join('')
      const exchangeTotalVal = exchItems.reduce((s, ei) => s + (ei.quantity || ei.qty || 0) * (ei.unit_price || 0), 0)
      exchangePrintHTML = `
        <div style="border-top:1px dashed #000;margin:6px 0;"></div>
        <div style="font-size:10px;font-weight:bold;margin-bottom:3px;">CAMBIOS / DEVOLUCIONES:</div>
        <table style="width:100%;border-collapse:collapse;font-size:10px;">
          <tbody>${exchangeRowsHTML}</tbody>
        </table>
        <div style="display:flex;justify-content:space-between;font-size:11px;color:#c00;margin-top:3px;"><span>Cambios:</span><span>-${formatCurrency(exchangeTotalVal)}</span></div>
      `
    }

    let paymentInfo = ''
    const paymentMethod = sale.payment_method
    if (paymentMethod === 'cash') {
      paymentInfo = `
        <div style="display:flex;justify-content:space-between;"><span>Recibido:</span><span>${formatCurrency(sale.cash_received || sale.total)}</span></div>
        <div style="display:flex;justify-content:space-between;font-weight:bold;"><span>Vuelto:</span><span>${formatCurrency(sale.cash_change || 0)}</span></div>
      `
    } else if (paymentMethod === 'debit' || paymentMethod === 'credit') {
      const details = sale.payment_details || {}
      paymentInfo = `
        <div style="display:flex;justify-content:space-between;"><span>Tarjeta:</span><span>${details.card_brand || 'N/A'}</span></div>
        <div style="display:flex;justify-content:space-between;"><span>Cupón:</span><span>#${details.voucher_number || 'N/A'}</span></div>
      `
    } else if (paymentMethod === 'combined') {
      const details = sale.payment_details || {}
      const splits = details.splits || []
      const splitsHTML = splits.map(s => {
        const label = { cash: 'Efectivo', debit: 'Débito', credit: 'Crédito', transfer: 'Transferencia' }[s.method] || s.method
        return `<div style="display:flex;justify-content:space-between;font-size:11px;color:#555;"><span>- ${label}:</span><span>${formatCurrency(s.amount)}</span></div>`
      }).join('')
      paymentInfo = `
        <div style="margin-top:2px;">
          <div style="font-weight:bold;font-size:11px;">Desglose Pago Mixto:</div>
          ${splitsHTML}
        </div>
      `
    }

    const payMethodLabel = { cash: 'Efectivo', debit: 'Débito', credit: 'Crédito', transfer: 'Transferencia', combined: 'Mixto', installment: 'Cuotas' }[paymentMethod] || paymentMethod

    const receiptHTML = `
      <div style="font-family:'Courier New',Courier,monospace;width:72mm;padding:4mm;font-size:12px;color:#000;background:#fff;">
        <div style="text-align:center;margin-bottom:8px;">
          <div style="font-size:16px;font-weight:bold;">${tenant?.name || 'Mi Negocio'}</div>
          <div style="font-size:10px;color:#555;margin-bottom:4px;">Ticket de Venta</div>
          <div style="font-size:10px;font-weight:bold;color:#ff3b30;border:1px solid #ff3b30;padding:2px 4px;display:inline-block;border-radius:3px;">TICKET NO FISCAL</div>
        </div>
        <div style="border-top:1px dashed #000;margin:6px 0;"></div>
        <div style="font-size:11px;margin-bottom:6px;">
          <div>Fecha: ${dateStr}</div>
          <div>Ticket: #${sale.ticket_number}</div>
          <div>Cajero: ${sale.profiles?.full_name || 'N/A'}</div>
          ${tenant?.subscription_plan === 'enterprise' ? `<div>Sucursal: ${sale.branches?.name || 'Casa Central'}</div>` : ''}
          <div>Origen: ${sale.online_orders ? `Pedido #${sale.online_orders.order_number} (${{
            online: 'Tienda Online',
            whatsapp: 'WhatsApp',
            phone: 'Teléfono',
            preventista: 'Preventa',
            pos: 'Pedido Caja'
          }[sale.online_orders.source] || sale.online_orders.source})` : 'Caja de Negocio'}</div>
        </div>
        <div style="border-top:1px dashed #000;margin:6px 0;"></div>
        <table style="width:100%;border-collapse:collapse;font-size:11px;">
          <thead>
            <tr style="border-bottom:1px solid #000;">
              <th style="text-align:left;padding:2px 0;">Prod</th>
              <th style="text-align:center;padding:2px 0;">Cant</th>
              <th style="text-align:right;padding:2px 0;">P.U.</th>
              <th style="text-align:right;padding:2px 0;">Subt</th>
            </tr>
          </thead>
          <tbody>${itemsHTML}</tbody>
        </table>
        <div style="border-top:1px dashed #000;margin:6px 0;"></div>
        ${exchangePrintHTML}
        <div style="font-size:12px;">
          <div style="display:flex;justify-content:space-between;font-size:16px;font-weight:bold;margin:4px 0;"><span>TOTAL:</span><span>${formatCurrency(sale.total)}</span></div>
        </div>
        <div style="border-top:1px dashed #000;margin:6px 0;"></div>
        <div style="font-size:11px;">
          <div style="display:flex;justify-content:space-between;"><span>Método de pago:</span><span>${payMethodLabel}</span></div>
          ${paymentInfo}
        </div>
        <div style="border-top:1px dashed #000;margin:6px 0;"></div>
        <div style="text-align:center;font-size:10px;color:#555;margin-top:8px;">
          ¡Gracias por su compra!
        </div>
        <div style="text-align:center;font-size:9px;color:#777;margin-top:6px;font-weight:bold;">
          TICKET NO FISCAL<br/>DOCUMENTO NO VÁLIDO COMO FACTURA
        </div>
      </div>
    `

    const printWindow = window.open('', '_blank', 'width=300,height=600')
    printWindow.document.write(`
      <html>
        <head>
          <title>Ticket #${sale.ticket_number}</title>
          <style>
            @media print {
              body { margin: 0; padding: 0; }
              @page { size: 80mm auto; margin: 0; }
            }
            body { margin: 0; padding: 0; background: #fff; }
          </style>
        </head>
        <body>
          ${receiptHTML}
          <script>window.onload = function() { window.print(); window.close(); }</script>
        </body>
      </html>
    `)
    printWindow.document.close()
  }

  const exportCSV = () => {
    if (filteredSales.length === 0) return

    const headers = ['Fecha', 'Ticket', 'Método de Pago', 'Estado', 'Items', 'Total']
    const rows = filteredSales.map(sale => [
      formatDateTime(sale.created_at),
      sale.ticket_number || '',
      getPaymentMethodLabel(sale),
      sale.status === 'completed' ? 'Completado' : 'Anulado',
      sale.sale_items?.length || 0,
      sale.total || 0
    ])

    const csvContent = [
      headers.join(','),
      ...rows.map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    ].join('\n')

    const blob = new Blob([String.fromCharCode(0xFEFF) + csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `ventas_${new Date().toISOString().split('T')[0]}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  return (
    <div>
      <div className="app-header">
        <div>
          <h1 style={{ fontFamily: 'var(--font-headline)', fontSize: '1.25rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Receipt size={20} style={{ color: 'var(--color-primary)' }} /> Historial de Ventas
          </h1>
          <p style={{ fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
            Registro completo de transacciones por cajero y turno
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginLeft: 'auto' }}>
          <button className="btn btn-primary" onClick={exportCSV} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <Download size={15} /> Exportar CSV
          </button>
        </div>
      </div>

      <div className="app-content">
        {/* Filters */}
        <div className="card" style={{ marginBottom: 'var(--space-6)' }}>
          <div className="card-body" style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
            <div className="form-input-icon" style={{ flex: '1', minWidth: '200px' }}>
              <span className="input-icon" style={{ display: 'flex', alignItems: 'center' }}><Search size={15} /></span>
              <input 
                className="form-input" 
                placeholder="Buscar por nro de ticket..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
              />
            </div>
            <select 
              className="form-select" 
              style={{ width: 'auto', minWidth: '150px' }}
              value={dateFilter}
              onChange={e => setDateFilter(e.target.value)}
            >
              <option value="all">Todas las fechas</option>
              <option value="today">Hoy</option>
              <option value="this_week">Últimos 7 días</option>
              <option value="this_month">Este mes</option>
            </select>
            <select 
              className="form-select" 
              style={{ width: 'auto', minWidth: '150px' }}
              value={paymentFilter}
              onChange={e => setPaymentFilter(e.target.value)}
            >
              <option value="all">Todos los pagos</option>
              {Object.entries(PAYMENT_METHOD_LABELS).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
            <select
              className="form-select"
              style={{ width: 'auto', minWidth: '170px' }}
              value={quickSaleFilter}
              onChange={e => setQuickSaleFilter(e.target.value)}
            >
              <option value="all">Todos los tickets</option>
              <option value="pending_detail">Solo sin detallar</option>
            </select>

            {/* Branch selector */}
            {tenant?.subscription_plan === 'enterprise' && !profile?.branch_id && (
              <select 
                className="form-select" 
                style={{ width: 'auto', minWidth: '150px' }}
                value={branchFilter}
                onChange={e => setBranchFilter(e.target.value)}
              >
                <option value="all">Todas las sucursales</option>
                <option value="central">Casa Central (Matriz)</option>
                {branches.map(b => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Data List */}
        <div className="card">
          <style>{`
            .sales-table-header {
              display: grid;
              grid-template-columns: 1fr 1fr 1fr 1fr 80px 100px;
              padding: 12px 16px;
              font-size: 0.75rem;
              font-weight: 700;
              color: var(--text-muted);
              text-transform: uppercase;
              border-bottom: 1px solid var(--border-color);
              letter-spacing: 0.04em;
            }
            .sales-table-row {
              display: grid;
              grid-template-columns: 1fr 1fr 1fr 1fr 80px 100px;
              align-items: center;
              padding: var(--space-4);
              border-bottom: 1px solid var(--border-color);
              background: var(--bg-input);
              transition: background 0.2s;
              cursor: pointer;
            }
            .sales-table-row:hover {
              background: var(--bg-card);
            }
            @media (max-width: 768px) {
              .sales-table-header {
                display: none !important;
              }
              .sales-table-row {
                display: flex !important;
                flex-direction: column !important;
                align-items: stretch !important;
                gap: 10px !important;
                padding: 14px !important;
                border-radius: var(--radius-md) !important;
                margin-bottom: 8px !important;
                border: 1px solid var(--border-color) !important;
                background: var(--bg-card) !important;
              }
              .sales-mobile-top {
                display: flex !important;
                justify-content: space-between !important;
                align-items: center !important;
              }
              .sales-mobile-middle {
                display: flex !important;
                justify-content: space-between !important;
                align-items: center !important;
                flex-wrap: wrap !important;
                gap: 6px !important;
              }
              .sales-mobile-bottom {
                display: flex !important;
                justify-content: space-between !important;
                align-items: center !important;
                border-top: 1px dashed rgba(255, 255, 255, 0.08) !important;
                padding-top: 8px !important;
                font-size: 0.75rem !important;
                color: var(--text-muted) !important;
              }
            }
            @media (min-width: 769px) {
              .sales-mobile-top, .sales-mobile-middle, .sales-mobile-bottom {
                display: contents !important;
              }
            }
          `}</style>
          {loading ? (
            <div style={{ padding: 'var(--space-8)', textAlign: 'center', color: 'var(--text-muted)' }}>
              Cargando historial...
            </div>
          ) : filteredSales.length === 0 ? (
            <div style={{ padding: 'var(--space-12)', textAlign: 'center' }}>
              <div style={{
                width: '56px',
                height: '56px',
                borderRadius: '16px',
                background: 'rgba(0, 229, 155, 0.08)',
                border: '1px solid rgba(0, 229, 155, 0.2)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--color-primary, #00e59b)',
                margin: '0 auto var(--space-4) auto'
              }}>
                <Inbox size={26} />
              </div>
              <h3 style={{ fontFamily: 'var(--font-headline)', fontSize: '1.25rem', marginBottom: 'var(--space-2)' }}>No se encontraron ventas</h3>
              <p style={{ color: 'var(--text-muted)' }}>No hay resultados para los filtros seleccionados.</p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <div className="sales-table-header">
                <div>Fecha</div>
                <div>Ticket / Canal</div>
                <div>Medio Pago</div>
                <div>Estado</div>
                <div style={{ textAlign: 'center' }}>Items</div>
                <div style={{ textAlign: 'right' }}>Total</div>
              </div>
              {filteredSales.map((sale) => (
                <div 
                  key={sale.id} 
                  className="sales-table-row"
                  onClick={() => printTicket(sale)}
                >
                  <div className="sales-mobile-top">
                    <div style={{ fontFamily: 'monospace', fontSize: '0.9rem', color: 'var(--color-primary)', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700, flexWrap: 'wrap' }}>
                      #{sale.ticket_number}
                      {(sale.payment_details?.is_quick_sale && (!sale.sale_items || sale.sale_items.length === 0)) && (
                        <span style={{ background: 'rgba(245, 158, 11, 0.15)', color: '#FBBF24', border: '1px solid rgba(245, 158, 11, 0.35)', borderRadius: '4px', fontSize: '0.625rem', fontWeight: 700, padding: '1px 6px', fontFamily: 'var(--font-body)' }}>
                          SIN DETALLAR
                        </span>
                      )}
                      {sale.payment_details?.is_quick_sale_detailed && (
                        <span style={{ background: 'rgba(45, 212, 191, 0.12)', color: 'var(--color-secondary)', border: '1px solid rgba(45, 212, 191, 0.3)', borderRadius: '4px', fontSize: '0.625rem', fontWeight: 700, padding: '1px 6px', fontFamily: 'var(--font-body)' }}>
                          DETALLADA
                        </span>
                      )}
                      {sale.exchange_items && sale.exchange_items.length > 0 && (
                        <span style={{ background: 'rgba(239,68,68,0.15)', color: 'var(--color-error)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: '4px', fontSize: '0.6rem', fontWeight: 700, padding: '1px 5px' }}>CAMBIO</span>
                      )}
                    </div>
                    <div style={{ textAlign: 'right', fontWeight: 800, fontSize: '1rem', color: 'var(--color-secondary)' }}>
                      {formatCurrency(sale.total)}
                    </div>
                  </div>

                  <div className="sales-mobile-middle">
                    <div>
                      <span style={{ fontWeight: 600, fontSize: '0.8125rem' }}>{formatDateTime(sale.created_at).split(', ')[0]}</span>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginLeft: '6px' }}>{formatDateTime(sale.created_at).split(', ')[1]}</span>
                    </div>
                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                      <span className="badge badge-neutral" style={{ background: 'rgba(255,255,255,0.06)', fontSize: '0.7rem' }}>
                        {getPaymentMethodLabel(sale)}
                      </span>
                      <span className={`badge ${sale.status === 'completed' ? 'badge-success' : 'badge-error'}`} style={{ fontSize: '0.7rem' }}>
                        {sale.status === 'completed' ? 'Completado' : 'Anulado'}
                      </span>
                    </div>
                  </div>

                  <div className="sales-mobile-bottom">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span style={{ color: sale.online_orders ? 'var(--color-secondary)' : 'var(--text-secondary)', fontWeight: 600 }}>
                        {sale.online_orders ? `Pedido #${sale.online_orders.order_number}` : 'Caja'}
                      </span>
                      {sale.profiles?.full_name && (
                        <span>• {sale.profiles.full_name}</span>
                      )}
                    </div>
                    <div>
                      {sale.sale_items?.length || 0} arts. →
                    </div>
                  </div>
                </div>
              ))}

              {/* Load More Button */}
              {hasMore && (
                <div style={{ padding: 'var(--space-6)', textAlign: 'center' }}>
                  <button 
                    className="btn btn-ghost" 
                    onClick={() => loadSales(false)}
                    disabled={loadingMore}
                  >
                    {loadingMore ? 'Cargando...' : 'Cargar más ventas'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Ticket Modal */}
      {selectedSale && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.8)', backdropFilter: 'blur(5px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 9999, padding: 'var(--space-4)'
        }} onClick={() => setSelectedSale(null)}>
          <div style={{
            background: '#fff', // Tickets are usually white like receipt paper
            color: '#000',
            width: '100%', maxWidth: '350px',
            borderRadius: 'var(--radius-md)',
            padding: 'var(--space-6)',
            boxShadow: '0 20px 40px rgba(0,0,0,0.5)',
            position: 'relative'
          }} onClick={e => e.stopPropagation()}>
            <div style={{ textAlign: 'center', marginBottom: 'var(--space-6)', borderBottom: '1px dashed #ccc', paddingBottom: 'var(--space-4)' }}>
              <div style={{ fontSize: '1.5rem', fontWeight: 800, textTransform: 'uppercase', marginBottom: '4px' }}>{tenant?.name || 'Comercio'}</div>
              <div style={{ fontSize: '0.8125rem', color: '#666', marginBottom: '6px' }}>Ticket de Venta</div>
              <div style={{ fontSize: '10px', fontWeight: 'bold', color: '#ff3b30', border: '1px solid #ff3b30', padding: '2px 4px', display: 'inline-block', borderRadius: '3px', marginBottom: '8px' }}>TICKET NO FISCAL</div>
              <div style={{ fontSize: '0.8125rem', color: '#666' }}>Nro: {selectedSale.ticket_number}</div>
              <div style={{ fontSize: '0.8125rem', color: '#666' }}>{formatDateTime(selectedSale.created_at)}</div>
              {selectedSale.profiles?.full_name && (
                <div style={{ fontSize: '0.8125rem', color: '#666' }}>Cajero: {selectedSale.profiles.full_name}</div>
              )}
              {tenant?.subscription_plan === 'enterprise' && (
                <div style={{ fontSize: '0.8125rem', color: '#666' }}>Sucursal: {selectedSale.branches?.name || 'Casa Central'}</div>
              )}
              <div style={{ fontSize: '0.8125rem', color: '#666' }}>
                Origen: {selectedSale.online_orders ? `Pedido #${selectedSale.online_orders.order_number} (${{
                  online: 'Tienda Online',
                  whatsapp: 'WhatsApp',
                  phone: 'Teléfono',
                  preventista: 'Preventa',
                  pos: 'Pedido Caja'
                }[selectedSale.online_orders.source] || selectedSale.online_orders.source})` : 'Caja de Negocio'}
              </div>
            </div>

            <div style={{ marginBottom: 'var(--space-4)', minHeight: '60px' }}>
              {(!selectedSale.sale_items || selectedSale.sale_items.length === 0) ? (
                <div style={{ padding: '12px', background: '#fffbeb', border: '1px dashed #f59e0b', borderRadius: '6px', textAlign: 'center', fontSize: '0.8125rem', color: '#92400e' }}>
                  <strong>Venta rápida por monto libre</strong>
                  {selectedSale.payment_details?.quick_note && (
                    <div style={{ marginTop: '4px', color: '#78350f' }}>Nota: {selectedSale.payment_details.quick_note}</div>
                  )}
                  <div style={{ marginTop: '4px', fontSize: '0.72rem' }}>Podés agregar los productos debajo cuando tengas tiempo.</div>
                </div>
              ) : (
                selectedSale.sale_items.map((item, idx) => (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', fontSize: '0.875rem' }}>
                    <div>{item.quantity}× {item.product_name}</div>
                    <div style={{ fontWeight: 600 }}>{formatCurrency(item.subtotal)}</div>
                  </div>
                ))
              )}
            </div>

            {/* Exchange/Return section in modal */}
            {selectedSale.exchange_items && selectedSale.exchange_items.length > 0 && (
              <div style={{ borderTop: '1px dashed #ccc', paddingTop: 'var(--space-3)', marginBottom: 'var(--space-4)' }}>
                <div style={{ fontSize: '0.7rem', fontWeight: 700, color: '#c00', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '6px' }}>Cambios / Devoluciones:</div>
                {selectedSale.exchange_items.map((ei, idx) => {
                  const qty = ei.quantity || ei.qty || 0
                  return (
                    <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px', fontSize: '0.8125rem' }}>
                      <div style={{ color: '#c00' }}>-{qty}× {ei.product_name} <span style={{ fontSize: '0.7rem', color: '#999' }}>({ei.reason})</span></div>
                      <div style={{ fontWeight: 600, color: '#c00' }}>-{formatCurrency(qty * ei.unit_price)}</div>
                    </div>
                  )
                })}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.875rem', fontWeight: 700, color: '#c00', borderTop: '1px solid #f5c6c6', paddingTop: '4px', marginTop: '4px' }}>
                  <span>Total cambios:</span>
                  <span>-{formatCurrency(selectedSale.exchange_total || selectedSale.exchange_items.reduce((s, ei) => s + (ei.quantity || ei.qty || 0) * ei.unit_price, 0))}</span>
                </div>
              </div>
            )}

            <div style={{ borderTop: '1px dashed #ccc', paddingTop: 'var(--space-4)', marginBottom: 'var(--space-6)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '1.25rem', fontWeight: 800 }}>
                <span>TOTAL:</span>
                <span>{formatCurrency(selectedSale.total)}</span>
              </div>
            </div>

            <div style={{ fontSize: '11px', marginBottom: 'var(--space-6)', borderTop: '1px dashed #ccc', paddingTop: 'var(--space-4)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ color: '#666' }}>Método de pago:</span>
                <span style={{ fontWeight: 600 }}>{{ cash: 'Efectivo', debit: 'Débito', credit: 'Crédito', transfer: 'Transferencia', combined: 'Mixto', installment: 'Cuotas' }[selectedSale.payment_method] || selectedSale.payment_method}</span>
              </div>
              {selectedSale.payment_method === 'cash' && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '2px' }}>
                    <span>Recibido:</span>
                    <span>{formatCurrency(selectedSale.cash_received || selectedSale.total)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', marginTop: '2px' }}>
                    <span>Vuelto:</span>
                    <span>{formatCurrency(selectedSale.cash_change || 0)}</span>
                  </div>
                </>
              )}
              {(selectedSale.payment_method === 'debit' || selectedSale.payment_method === 'credit') && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '2px' }}>
                    <span>Tarjeta:</span>
                    <span>{selectedSale.payment_details?.card_brand || 'N/A'}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', marginTop: '2px' }}>
                    <span>Cupón:</span>
                    <span>#{selectedSale.payment_details?.voucher_number || 'N/A'}</span>
                  </div>
                </>
              )}
              {selectedSale.payment_method === 'combined' && (
                <div style={{ marginTop: '4px' }}>
                  <div style={{ fontWeight: 'bold', fontSize: '10px', color: '#666' }}>Desglose Pago Mixto:</div>
                  {(selectedSale.payment_details?.splits || []).map((s, idx) => {
                    const label = { cash: 'Efectivo', debit: 'Débito', credit: 'Crédito', transfer: 'Transferencia' }[s.method] || s.method
                    return (
                      <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', color: '#555', paddingLeft: '8px', marginTop: '2px' }}>
                        <span>- {label}:</span>
                        <span>{formatCurrency(s.amount)}</span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <div style={{ textAlign: 'center', fontSize: '10px', color: '#666', marginBottom: '8px' }}>
              ¡Gracias por su compra!
            </div>
            <div style={{ textAlign: 'center', fontSize: '9px', color: '#777', marginBottom: 'var(--space-6)', fontWeight: 'bold' }}>
              TICKET NO FISCAL<br/>DOCUMENTO NO VÁLIDO COMO FACTURA
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <button
                type="button"
                onClick={() => openEditItemsModal(selectedSale)}
                style={{
                  width: '100%',
                  padding: '10px',
                  background: '#0f172a',
                  color: '#2dd4bf',
                  border: '1px solid #0d9488',
                  borderRadius: '6px',
                  fontWeight: 700,
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px'
                }}
              >
                <Edit size={15} /> {(!selectedSale.sale_items || selectedSale.sale_items.length === 0) ? 'Detallar Productos de este Ticket' : 'Editar Productos del Ticket'}
              </button>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button onClick={() => setSelectedSale(null)} style={{ flex: 1, padding: '10px', background: '#f0f0f0', border: 'none', borderRadius: '4px', fontWeight: 600, cursor: 'pointer' }}>
                  Cerrar
                </button>
                <button onClick={() => handlePrintReceipt(selectedSale)} style={{ flex: 1, padding: '10px', background: 'var(--color-primary)', color: '#fff', border: 'none', borderRadius: '4px', fontWeight: 600, cursor: 'pointer' }}>
                  Imprimir
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Ticket Product Editor Modal */}
      {editingSale && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(6px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 10000, padding: '16px'
        }} onClick={() => !savingEditedSale && setEditingSale(null)}>
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: 'var(--bg-card)',
              border: '1px solid var(--border-color)',
              borderRadius: 'var(--radius-xl)',
              width: '100%',
              maxWidth: '580px',
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              boxShadow: '0 25px 50px rgba(0,0,0,0.6)'
            }}
          >
            {/* Editor Header */}
            <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#fff', fontFamily: 'var(--font-headline)' }}>
                  Detallar Productos · Ticket #{editingSale.ticket_number}
                </h3>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                  {formatDateTime(editingSale.created_at)} {editingSale.profiles?.full_name ? `· ${editingSale.profiles.full_name}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => !savingEditedSale && setEditingSale(null)}
                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '4px' }}
              >
                <X size={20} />
              </button>
            </div>

            {/* Editor Body */}
            <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '14px', flex: 1 }}>
              {/* Totals comparison */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid var(--border-color)' }}>
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Cobrado Original</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#fff', marginTop: '2px' }}>{formatCurrency(editingSale.total)}</div>
                </div>
                <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-md)', background: 'var(--bg-surface)', border: '1px solid rgba(45, 212, 191, 0.3)' }}>
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Suma Detallada</div>
                  <div style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--color-secondary)', marginTop: '2px' }}>{formatCurrency(editedItemsTotal)}</div>
                </div>
              </div>

              {/* Search products */}
              <div style={{ position: 'relative' }}>
                <div className="form-input-icon">
                  <span className="input-icon" style={{ display: 'flex', alignItems: 'center' }}><Search size={15} /></span>
                  <input
                    className="form-input"
                    placeholder="Buscar producto para agregar al ticket (nombre o código)..."
                    value={editorSearch}
                    onChange={e => setEditorSearch(e.target.value)}
                    style={{ background: 'var(--bg-base)', border: '1px solid var(--border-color)', color: '#fff' }}
                  />
                </div>
                {editorSearch.trim() !== '' && (
                  <div style={{
                    position: 'absolute', top: '100%', left: 0, right: 0, marginTop: '4px',
                    background: 'var(--bg-surface)', border: '1px solid var(--border-color)',
                    borderRadius: 'var(--radius-md)', maxHeight: '220px', overflowY: 'auto', zIndex: 20,
                    boxShadow: '0 10px 30px rgba(0,0,0,0.5)'
                  }}>
                    {editorProducts
                      .filter(p => {
                        const q = editorSearch.toLowerCase()
                        return p.name?.toLowerCase().includes(q) || p.barcode?.toLowerCase().includes(q) || p.reference_code?.toLowerCase().includes(q)
                      })
                      .slice(0, 8)
                      .map(prod => (
                        <div
                          key={prod.id}
                          onClick={() => addProductToEditor(prod)}
                          style={{
                            padding: '10px 12px',
                            borderBottom: '1px solid var(--border-color)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            cursor: 'pointer'
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 600, color: '#fff', fontSize: '0.875rem' }}>{prod.name}</div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                              {prod.control_stock !== false ? `Stock: ${prod.stock_quantity}` : 'Sin control de stock'}
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontWeight: 700, color: 'var(--color-secondary)' }}>{formatCurrency(prod.sale_price)}</span>
                            <Plus size={16} style={{ color: 'var(--color-secondary)' }} />
                          </div>
                        </div>
                      ))}
                    {editorProducts.filter(p => {
                      const q = editorSearch.toLowerCase()
                      return p.name?.toLowerCase().includes(q) || p.barcode?.toLowerCase().includes(q) || p.reference_code?.toLowerCase().includes(q)
                    }).length === 0 && (
                      <div style={{ padding: '12px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.8125rem' }}>
                        No se encontraron productos
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Current items list */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {editingItems.length === 0 ? (
                  <div style={{ padding: '20px', textAlign: 'center', color: 'var(--text-muted)', background: 'var(--bg-surface)', borderRadius: 'var(--radius-md)', border: '1px dashed var(--border-color)', fontSize: '0.85rem' }}>
                    Todavía no agregaste productos a este ticket. Buscá arriba para ir cargándolos.
                  </div>
                ) : (
                  editingItems.map((item, idx) => (
                    <div key={`${item.product_id || item.product_name}-${idx}`} style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                      padding: '10px 12px',
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-color)',
                      borderRadius: 'var(--radius-md)',
                      flexWrap: 'wrap'
                    }}>
                      <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                        <div style={{ fontWeight: 700, color: '#fff', fontSize: '0.875rem' }} className="truncate">{item.product_name}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Unit: {formatCurrency(item.unit_price)}</div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={item.quantity}
                          onChange={e => updateEditorItemQty(idx, e.target.value)}
                          style={{
                            width: '72px',
                            padding: '6px 8px',
                            textAlign: 'center',
                            background: 'var(--bg-base)',
                            border: '1px solid var(--border-color)',
                            borderRadius: '6px',
                            color: '#fff',
                            fontWeight: 700,
                            fontSize: '0.875rem'
                          }}
                        />
                        <div style={{ minWidth: '80px', textAlign: 'right', fontWeight: 700, color: 'var(--color-secondary)', fontSize: '0.9rem' }}>
                          {formatCurrency(item.subtotal)}
                        </div>
                        <button
                          type="button"
                          onClick={() => removeEditorItem(idx)}
                          style={{ background: 'transparent', border: 'none', color: 'var(--color-error)', cursor: 'pointer', padding: '4px' }}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Options */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 12px', background: 'rgba(255,255,255,0.03)', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-color)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8125rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                  <input type="checkbox" checked={deductStockOnEdit} onChange={e => setDeductStockOnEdit(e.target.checked)} />
                  Descontar del stock los productos agregados
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.8125rem', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                  <input type="checkbox" checked={updateTotalOnEdit} onChange={e => setUpdateTotalOnEdit(e.target.checked)} />
                  Actualizar el total del ticket a {formatCurrency(editedItemsTotal)} (por defecto mantiene {formatCurrency(editingSale.total)})
                </label>
              </div>
            </div>

            {/* Editor Footer */}
            <div style={{ padding: '14px 20px', borderTop: '1px solid var(--border-color)', display: 'flex', gap: '10px' }}>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ flex: 1 }}
                disabled={savingEditedSale}
                onClick={() => setEditingSale(null)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                disabled={savingEditedSale}
                onClick={handleSaveEditedItems}
              >
                <Check size={16} /> {savingEditedSale ? 'Guardando...' : 'Guardar Detalle'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
