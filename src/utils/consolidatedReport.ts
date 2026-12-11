import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { Contract, Owner, Payment, Property, Tenant } from '../types';

export const MONTH_ABBR = [
  'JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN',
  'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ',
] as const;

export const MONTH_NAMES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
] as const;

export const CONSOLIDATED_COLUMNS = [
  'LOCADOR',
  'LOCATÁRIO',
  'ALUGUEL ORIG.',
  'DATA ORIG',
  'VALOR PAGO',
  'DATA PAG',
  'VALOR CONDOMINIO',
  'DATA ORIG',
  'COMISSÃO',
  'MÊS REAJ',
  'VENC. CONTRATO',
  'VALOR REPASSE',
  'DATA',
] as const;

export interface ConsolidatedReportRow {
  id: string;
  locador: string;
  locatario: string;
  aluguelOrig: number;
  dataOrigAluguel: number | null;
  valorPago: number | null;
  dataPag: string;
  valorCondominio: number | null;
  dataOrigCondominio: string;
  comissao: number;
  mesReaj: string;
  vencContrato: string;
  valorRepasse: number;
  dataRepasse: string;
  isPaid: boolean;
  isTransferDone: boolean;
  contractExpired: boolean;
  hasPaymentRecord: boolean;
}

export interface ConsolidatedReportTotals {
  aluguelOrig: number;
  valorPago: number;
  valorCondominio: number;
  comissao: number;
  valorRepasse: number;
}

export interface ConsolidatedReportData {
  title: string;
  rows: ConsolidatedReportRow[];
  totals: ConsolidatedReportTotals;
}

function safeParseArray(raw?: string | null): any[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Formats YYYY-MM-DD (or ISO timestamp) into DD/MM/YYYY for Brazilian reports. */
export function formatReportDate(dateStr?: string | null): string {
  if (!dateStr) return '';
  const pure = dateStr.substring(0, 10);
  const parts = pure.split('-');
  if (parts.length !== 3) return dateStr;
  const [year, month, day] = parts;
  if (!year || !month || !day) return dateStr;
  return `${day}/${month}/${year}`;
}

/** Extracts the 3-letter Portuguese month abbreviation (JAN..DEZ) from an adjustment or start date. */
function getAdjustmentMonthAbbr(contract?: Contract): string {
  const refDate =
    contract?.next_adjustment_date ||
    contract?.last_adjustment_date ||
    contract?.start_date;
  if (!refDate) return '';
  const parts = refDate.substring(0, 10).split('-');
  const monthNum = parseInt(parts[1], 10);
  if (Number.isNaN(monthNum) || monthNum < 1 || monthNum > 12) return '';
  return MONTH_ABBR[monthNum - 1];
}

/** Extracts condominium charge from payment extras, contract extras, or contract general charges. */
function extractCondoValue(contract?: Contract, payment?: Payment): number | null {
  const paymentExtras = safeParseArray(payment?.extra_payments);
  const paymentCondo = paymentExtras
    .filter((item) => /condom/i.test(String(item?.description || '')))
    .reduce((sum, item) => sum + (Number(item?.value) || 0), 0);
  if (paymentCondo > 0) return paymentCondo;

  const contractExtras = safeParseArray(contract?.extra_charges);
  const contractCondo = contractExtras
    .filter((item) => /condom/i.test(String(item?.description || '')))
    .reduce((sum, item) => sum + (Number(item?.value) || 0), 0);
  if (contractCondo > 0) return contractCondo;

  if ((contract?.charges || 0) > 0 && contract?.condo_status !== 'n/a') {
    return Number(contract!.charges);
  }

  return null;
}

/** Formats YYYY-MM into "DEZ - 2026". */
export function formatMonthTitle(monthKey: string): string {
  const [year, monthStr] = monthKey.split('-');
  const monthIdx = parseInt(monthStr, 10) - 1;
  const abbr = MONTH_ABBR[monthIdx] || monthStr;
  return `${abbr} - ${year}`;
}

interface BuildParams {
  monthKey: string;
  contracts: Contract[];
  payments: Payment[];
  properties: Property[];
  owners: Owner[];
  tenants: Tenant[];
}

/**
 * Builds the consolidated monthly report rows combining payments for the selected month
 * and active contracts without a generated payment row yet.
 */
export function buildConsolidatedReportData({
  monthKey,
  contracts,
  payments,
  properties,
  owners,
  tenants,
}: BuildParams): ConsolidatedReportData {
  const propertyMap = new Map(properties.map((p) => [p.id, p]));
  const ownerMap = new Map(owners.map((o) => [o.id, o]));
  const tenantMap = new Map(tenants.map((t) => [t.id, t]));
  const contractMap = new Map(contracts.map((c) => [c.id, c]));

  const monthPayments = payments.filter((p) => {
    const dueMonth = p.due_date?.substring(0, 7);
    const receivedMonth = p.received_date?.substring(0, 7);
    return dueMonth === monthKey || (!dueMonth && receivedMonth === monthKey);
  });

  const coveredContractIds = new Set<number>();
  const rows: ConsolidatedReportRow[] = [];

  const createRow = (contract: Contract | undefined, payment?: Payment): ConsolidatedReportRow => {
    const property = contract ? propertyMap.get(contract.property_id) : undefined;
    const owner = property ? ownerMap.get(property.owner_id) : undefined;
    const tenant = contract ? tenantMap.get(contract.tenant_id) : undefined;

    const locador = owner?.name || contract?.owner_name || payment?.owner_name || '-';
    const locatario = tenant?.name || contract?.tenant_name || payment?.tenant_name || '-';

    const aluguelOrig = Number(contract?.rent_value || 0);
    const dueDayFromPayment = payment?.due_date ? parseInt(payment.due_date.substring(8, 10), 10) : null;
    const dataOrigAluguel = contract?.due_day ?? (Number.isNaN(dueDayFromPayment) ? null : dueDayFromPayment);

    const isPaid = payment?.status === 'paid';
    const valorPago = isPaid && payment?.amount_paid != null ? Number(payment.amount_paid) : null;
    const dataPag = isPaid && payment?.received_date ? payment.received_date.substring(0, 10) : '';

    const valorCondominio = extractCondoValue(contract, payment);

    const taxRate = Number(contract?.admin_tax ?? contract?.fees ?? 0);
    const computedCommission = aluguelOrig > 0 ? (aluguelOrig * taxRate) / 100 : 0;
    const comissao =
      payment?.commission_value != null && Number(payment.commission_value) > 0
        ? Number(payment.commission_value)
        : computedCommission;

    const mesReaj = getAdjustmentMonthAbbr(contract);
    const vencContrato = contract?.end_date ? contract.end_date.substring(0, 10) : '';

    const computedTransfer = Math.max(0, aluguelOrig - comissao);
    const valorRepasse =
      payment?.transfer_amount != null && Number(payment.transfer_amount) > 0
        ? Number(payment.transfer_amount)
        : contract?.transfer_value != null && Number(contract.transfer_value) > 0
        ? Number(contract.transfer_value)
        : computedTransfer;

    const isTransferDone = payment?.transfer_status === 'done';
    const dataRepasse =
      isTransferDone && payment?.transfer_date ? payment.transfer_date.substring(0, 10) : '';

    const monthEnd = `${monthKey}-31`;
    const contractExpired = Boolean(vencContrato && vencContrato < monthEnd && contract?.status !== 'finalizado');

    return {
      id: payment ? `pay-${payment.id}` : `con-${contract?.id}`,
      locador,
      locatario,
      aluguelOrig,
      dataOrigAluguel,
      valorPago,
      dataPag,
      valorCondominio,
      dataOrigCondominio: '',
      comissao,
      mesReaj,
      vencContrato,
      valorRepasse,
      dataRepasse,
      isPaid,
      isTransferDone,
      contractExpired,
      hasPaymentRecord: Boolean(payment),
    };
  };

  for (const payment of monthPayments) {
    coveredContractIds.add(payment.contract_id);
    rows.push(createRow(contractMap.get(payment.contract_id), payment));
  }

  for (const contract of contracts) {
    if (coveredContractIds.has(contract.id)) continue;
    if (contract.status === 'finalizado' || contract.status === 'suspenso') continue;
    const startMonth = contract.start_date?.substring(0, 7);
    if (startMonth && startMonth > monthKey) continue;
    rows.push(createRow(contract));
  }

  rows.sort((a, b) => {
    const dayA = a.dataOrigAluguel ?? 99;
    const dayB = b.dataOrigAluguel ?? 99;
    if (dayA !== dayB) return dayA - dayB;
    const ownerCmp = a.locador.localeCompare(b.locador, 'pt-BR');
    if (ownerCmp !== 0) return ownerCmp;
    return a.locatario.localeCompare(b.locatario, 'pt-BR');
  });

  const totals = rows.reduce<ConsolidatedReportTotals>(
    (acc, row) => ({
      aluguelOrig: acc.aluguelOrig + row.aluguelOrig,
      valorPago: acc.valorPago + (row.valorPago ?? 0),
      valorCondominio: acc.valorCondominio + (row.valorCondominio ?? 0),
      comissao: acc.comissao + row.comissao,
      valorRepasse: acc.valorRepasse + row.valorRepasse,
    }),
    { aluguelOrig: 0, valorPago: 0, valorCondominio: 0, comissao: 0, valorRepasse: 0 },
  );

  return {
    title: formatMonthTitle(monthKey),
    rows,
    totals,
  };
}

function roundCurrency(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function buildExportMatrix(data: ConsolidatedReportData): (string | number)[][] {
  const header: (string | number)[] = [...CONSOLIDATED_COLUMNS];
  const body = data.rows.map((r) => [
    r.locador,
    r.locatario,
    roundCurrency(r.aluguelOrig),
    r.dataOrigAluguel ?? '',
    r.valorPago != null ? roundCurrency(r.valorPago) : '',
    r.dataPag ? formatReportDate(r.dataPag) : '',
    r.valorCondominio != null ? roundCurrency(r.valorCondominio) : '',
    r.dataOrigCondominio,
    roundCurrency(r.comissao),
    r.mesReaj,
    r.vencContrato ? formatReportDate(r.vencContrato) : '',
    roundCurrency(r.valorRepasse),
    r.dataRepasse ? formatReportDate(r.dataRepasse) : '',
  ]);

  const totalsRow: (string | number)[] = [
    'TOTAIS',
    `${data.rows.length} registro(s)`,
    roundCurrency(data.totals.aluguelOrig),
    '',
    roundCurrency(data.totals.valorPago),
    '',
    roundCurrency(data.totals.valorCondominio),
    '',
    roundCurrency(data.totals.comissao),
    '',
    '',
    roundCurrency(data.totals.valorRepasse),
    '',
  ];

  return [[data.title], header, ...body, totalsRow];
}

/** Downloads the consolidated monthly report as an .xlsx spreadsheet. */
export function exportConsolidatedXlsx(data: ConsolidatedReportData, monthKey: string): void {
  const matrix = buildExportMatrix(data);
  const worksheet = XLSX.utils.aoa_to_sheet(matrix);

  worksheet['!cols'] = [
    { wch: 18 }, // LOCADOR
    { wch: 22 }, // LOCATÁRIO
    { wch: 14 }, // ALUGUEL ORIG.
    { wch: 10 }, // DATA ORIG
    { wch: 14 }, // VALOR PAGO
    { wch: 12 }, // DATA PAG
    { wch: 18 }, // VALOR CONDOMINIO
    { wch: 10 }, // DATA ORIG
    { wch: 12 }, // COMISSÃO
    { wch: 10 }, // MÊS REAJ
    { wch: 15 }, // VENC. CONTRATO
    { wch: 14 }, // VALOR REPASSE
    { wch: 12 }, // DATA
  ];

  // Format currency columns (C=2, E=4, G=6, I=8, L=11) from row 2 onwards
  const currencyCols = [2, 4, 6, 8, 11];
  for (let r = 2; r < matrix.length; r++) {
    for (const c of currencyCols) {
      const cellRef = XLSX.utils.encode_cell({ r, c });
      const cell = worksheet[cellRef];
      if (cell && typeof cell.v === 'number') {
        cell.z = '#,##0.00';
      }
    }
  }

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, data.title.replace(/[^\w\s-]/g, ''));
  XLSX.writeFile(workbook, `relatorio_consolidado_${monthKey}.xlsx`);
}

/** Downloads the consolidated monthly report as a UTF-8 BOM .csv file. */
export function exportConsolidatedCsv(data: ConsolidatedReportData, monthKey: string): void {
  const matrix = buildExportMatrix(data);
  const csv = Papa.unparse(matrix);
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `relatorio_consolidado_${monthKey}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
