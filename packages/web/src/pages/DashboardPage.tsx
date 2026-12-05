import { HttpError } from '@oazapfts/runtime';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Tooltip,
  type TooltipValueType,
  XAxis,
  YAxis
} from 'recharts';
import { getMonthlyReport, getSpendingTrend, type MonthlyReport } from '@/api';
import { buttonStyles } from '@/components/buttonStyles';
import { ReceiptRows, useReceiptListQuery } from '@/components/HouseholdReceiptList';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { type ChartConfig, ChartContainer } from '@/components/ui/chart';
import { readHouseholdResource } from '@/features/households/householdAccess';
import { useHouseholdAccess } from '@/features/households/useHouseholdAccess';

function toMonthValue(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function formatMonth(month: string, style: 'short' | 'long' = 'short') {
  const [year, value] = month.split('-').map(Number);
  return new Intl.DateTimeFormat('de-CH', {
    month: style,
    year: style === 'long' ? 'numeric' : undefined
  }).format(new Date(year, value - 1, 1));
}

function formatRappenAsChf(value: TooltipValueType | undefined) {
  if (typeof value !== 'number' && typeof value !== 'string') return '';
  return formatChf(Number(value));
}

function formatChf(value: number, signDisplay: Intl.NumberFormatOptions['signDisplay'] = 'auto') {
  return `CHF ${new Intl.NumberFormat('de-CH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay
  }).format(value / 100)}`;
}

const percentFormat = new Intl.NumberFormat('de-CH', {
  style: 'percent',
  signDisplay: 'exceptZero',
  maximumFractionDigits: 1
});

function MonthComparison({
  report,
  displayedMonth,
  previousMonth
}: {
  report: MonthlyReport;
  displayedMonth: string;
  previousMonth: string;
}) {
  const previousTotal = report.previous_month_total_rappen;
  const difference = report.total_rappen - previousTotal;

  return (
    <dl className="mt-2 grid gap-3 text-sm md:grid-cols-2">
      <div>
        <dt className="text-gray-600">{displayedMonth}</dt>
        <dd className="font-medium">{formatRappenAsChf(report.total_rappen)}</dd>
      </div>
      <div>
        <dt className="text-gray-600">{previousMonth}</dt>
        <dd className="font-medium">{formatRappenAsChf(previousTotal)}</dd>
      </div>
      <div className="md:col-span-2">
        <dt className="text-gray-600">Differenz zum Vormonat</dt>
        <dd className="flex flex-wrap items-baseline gap-x-2 font-medium">
          <span>{formatChf(difference, 'exceptZero')}</span>
          {previousTotal !== 0 && <span>({percentFormat.format(difference / previousTotal)})</span>}
        </dd>
        {previousTotal === 0 && (
          <dd className="text-gray-600">
            Keine Prozentangabe bei Gesamtausgaben von CHF 0.00 im Vormonat.
          </dd>
        )}
      </div>
    </dl>
  );
}

const monthlyChartConfig = {
  total_rappen: { label: 'Ausgaben', color: 'var(--chart-1)' }
} satisfies ChartConfig;

const categoryChartConfig = {
  total_rappen: { label: 'Ausgaben', color: 'var(--chart-2)' },
  unassigned: { label: 'Abweichungen', color: 'var(--chart-5)' }
} satisfies ChartConfig;

const storeChartConfig = {
  total_rappen: { label: 'Ausgaben', color: 'var(--chart-3)' }
} satisfies ChartConfig;

const UNASSIGNED_LABEL = 'Nicht zugeordnet';
const DEVIATION_LABEL = 'Rabatte und Abweichungen';

function receiptCountLabel(count: number) {
  return count === 1 ? '1 ausgewerteter Kassenzettel' : `${count} ausgewertete Kassenzettel`;
}

function reportErrorMessage(error: Error) {
  return error instanceof HttpError && error.status === 501
    ? 'Diese Auswertung ist derzeit nicht verfügbar.'
    : error.message;
}

function shouldRetryReport(failureCount: number, error: Error) {
  return !(error instanceof HttpError && error.status === 501) && failureCount < 3;
}

export function DashboardPage() {
  // biome-ignore lint/style/noNonNullAssertion: the route always has :householdId
  const householdId = useParams().householdId!;
  return <DashboardContent key={householdId} householdId={householdId} />;
}

function DashboardContent({ householdId }: { householdId: string }) {
  const queryClient = useQueryClient();
  const [selectedMonth, setSelectedMonth] = useState(() => {
    return toMonthValue(new Date());
  });
  const currentMonth = toMonthValue(new Date());
  const [year, month] = selectedMonth.split('-').map(Number);
  const selectedMonthDate = new Date(year, month - 1, 1);
  const displayedMonth = new Intl.DateTimeFormat('de-CH', {
    month: 'long',
    year: 'numeric'
  }).format(selectedMonthDate);
  const previousMonth = formatMonth(toMonthValue(new Date(year, month - 2, 1)), 'long');

  const household = useHouseholdAccess(householdId);
  const accessVerified = household.isFetchedAfterMount && household.isSuccess && !!household.data;

  const monthlyReport = useQuery({
    queryKey: ['monthlyReport', householdId, selectedMonth],
    queryFn: ({ signal }) =>
      readHouseholdResource(
        queryClient,
        householdId,
        (options) => getMonthlyReport({ householdId, month: selectedMonth }, options),
        signal
      ),
    enabled: accessVerified,
    retry: shouldRetryReport
  });
  const spendingTrend = useQuery({
    queryKey: ['spendingTrend', householdId, 6],
    queryFn: ({ signal }) =>
      readHouseholdResource(
        queryClient,
        householdId,
        (options) => getSpendingTrend({ householdId, months: 6 }, options),
        signal
      ),
    enabled: accessVerified,
    retry: shouldRetryReport
  });
  const receiptList = useReceiptListQuery(householdId, selectedMonth, accessVerified);
  const receiptRows = receiptList.data?.receipts;

  // Items rarely add up to the receipt totals exactly. The difference gets its own row,
  // so the bars add up to the month total (#82).
  const unassigned = monthlyReport.data?.unassigned_rappen ?? 0;
  const categoryData = [
    ...[...(monthlyReport.data?.by_category ?? [])]
      .sort((a, b) => b.total_rappen - a.total_rappen)
      .map((entry) => ({ ...entry, unassigned: false })),
    ...(unassigned === 0
      ? []
      : [
          {
            category: unassigned > 0 ? UNASSIGNED_LABEL : DEVIATION_LABEL,
            total_rappen: unassigned,
            unassigned: true
          }
        ])
  ];
  const storeData = [...(monthlyReport.data?.by_store ?? [])]
    .sort((a, b) => b.total_rappen - a.total_rappen)
    .map((entry) => ({ ...entry, store: entry.store ?? 'Geschäft nicht erkannt' }));
  const trendMonths = spendingTrend.data?.months ?? [];

  function changeMonth(offset: number) {
    setSelectedMonth(toMonthValue(new Date(year, month - 1 + offset, 1)));
  }

  if (household.data === null) {
    return (
      <div className="text-red-600">
        <p role="alert">Dieser Haushalt ist nicht verfügbar.</p>
        <Link to="/" className="underline">
          Zu meinen Haushalten
        </Link>
      </div>
    );
  }
  if (!household.isFetchedAfterMount || household.isPending) return <p>Laden…</p>;
  if (household.isError) {
    return (
      <div className="text-red-600">
        <p role="alert">{household.error.message}</p>
        <Link to="/" className="underline">
          Zu meinen Haushalten
        </Link>
      </div>
    );
  }
  return (
    <main>
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="mt-1 text-sm text-gray-600">{household.data.name}</p>
      </header>

      <div className="mb-6">
        <h2 className="mb-1 text-sm font-medium">Monat auswählen</h2>
        <nav aria-label="Monatsauswahl" className="flex items-center gap-3">
          <button
            type="button"
            aria-label="Vorheriger Monat"
            onClick={() => changeMonth(-1)}
            className={buttonStyles.icon}
          >
            <ChevronLeft className="mx-auto size-4" aria-hidden="true" />
          </button>
          <p aria-live="polite" className="min-w-36 text-center font-medium">
            {displayedMonth}
          </p>
          <button
            type="button"
            aria-label="Nächster Monat"
            onClick={() => changeMonth(1)}
            disabled={selectedMonth >= currentMonth}
            className={buttonStyles.icon}
          >
            <ChevronRight className="mx-auto size-4" aria-hidden="true" />
          </button>
        </nav>
        <p className="mt-2 text-sm text-gray-600">
          Die Auswahl steuert den Vormonatsvergleich sowie die Kategorie- und Supermarktansicht. Der
          Monatsverlauf zeigt unabhängig davon sechs Monate.
        </p>
      </div>

      <section aria-label="Kennzahlen" className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <article aria-labelledby="monthly-comparison">
          <Card className="h-full">
            <CardHeader>
              <CardTitle id="monthly-comparison">Gesamtausgaben</CardTitle>
            </CardHeader>
            <CardContent>
              {monthlyReport.isPending ? (
                <p className="mt-2 text-sm text-gray-600">Gesamtausgaben werden geladen…</p>
              ) : monthlyReport.isError ? (
                <p className="mt-2 text-sm text-red-600">
                  {reportErrorMessage(monthlyReport.error)}
                </p>
              ) : monthlyReport.data ? (
                <MonthComparison
                  report={monthlyReport.data}
                  displayedMonth={displayedMonth}
                  previousMonth={previousMonth}
                />
              ) : null}
            </CardContent>
          </Card>
        </article>
        <article aria-labelledby="receipt-count">
          <Card className="h-full">
            <CardHeader>
              <CardTitle id="receipt-count">Kassenzettel</CardTitle>
            </CardHeader>
            <CardContent>
              {monthlyReport.isPending ? (
                <p className="mt-2 text-sm text-gray-600">Anzahl wird geladen…</p>
              ) : monthlyReport.isError ? (
                <p className="mt-2 text-sm text-red-600">
                  {reportErrorMessage(monthlyReport.error)}
                </p>
              ) : monthlyReport.data ? (
                <>
                  <p className="mt-2 text-sm font-medium">
                    {receiptCountLabel(monthlyReport.data.receipt_count)}
                  </p>
                  <p className="mt-1 text-sm text-gray-600">im {displayedMonth}</p>
                </>
              ) : null}
            </CardContent>
          </Card>
        </article>
      </section>

      <div className="grid grid-cols-1 gap-4">
        <section aria-labelledby="monthly-spending">
          <Card>
            <CardContent className="space-y-3">
              <div className="mb-4">
                <CardTitle id="monthly-spending">Ausgaben pro Monat</CardTitle>
                {spendingTrend.isSuccess && trendMonths.length > 0 ? (
                  <p className="mt-1 text-sm text-gray-600">
                    {formatMonth(trendMonths[0].month, 'long')} bis{' '}
                    {formatMonth(trendMonths[trendMonths.length - 1].month, 'long')}
                  </p>
                ) : null}
              </div>
              {spendingTrend.isPending ? (
                <p className="text-sm text-gray-600">Monatsverlauf wird geladen…</p>
              ) : spendingTrend.isError ? (
                <p className="text-sm text-red-600">{reportErrorMessage(spendingTrend.error)}</p>
              ) : trendMonths.every(({ total_rappen }) => total_rappen === 0) ? (
                <p className="text-sm text-gray-600">
                  Für diesen Zeitraum liegen keine Auswertungsdaten vor.
                </p>
              ) : (
                <div role="img" aria-label="Säulendiagramm mit Ausgaben pro Monat in CHF">
                  <ChartContainer
                    config={monthlyChartConfig}
                    className="aspect-auto h-[280px] w-full min-w-0"
                  >
                    <BarChart data={trendMonths} margin={{ top: 8, right: 8, bottom: 8, left: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis
                        dataKey="month"
                        tickFormatter={(month: string) => formatMonth(month)}
                      />
                      <YAxis tickFormatter={formatRappenAsChf} width={90} />
                      <Tooltip
                        labelFormatter={(month) => formatMonth(String(month), 'long')}
                        formatter={(value) => formatRappenAsChf(value)}
                      />
                      <Bar
                        isAnimationActive={false}
                        dataKey="total_rappen"
                        fill="var(--color-total_rappen)"
                        name="Ausgaben"
                      />
                    </BarChart>
                  </ChartContainer>
                </div>
              )}
            </CardContent>
          </Card>
        </section>

        <section aria-labelledby="category-spending">
          <Card>
            <CardContent className="space-y-3">
              <CardTitle id="category-spending">Ausgaben nach Kategorie</CardTitle>
              {monthlyReport.isPending ? (
                <p className="mt-2 text-sm text-gray-600">Kategorieauswertung wird geladen…</p>
              ) : monthlyReport.isError ? (
                <p className="mt-2 text-sm text-red-600">
                  {reportErrorMessage(monthlyReport.error)}
                </p>
              ) : categoryData.length === 0 ? (
                <p className="mt-2 text-sm text-gray-600">
                  Für {displayedMonth} liegen keine Auswertungsdaten vor.
                </p>
              ) : (
                <div
                  role="img"
                  aria-label={`Ausgaben nach Kategorie für ${displayedMonth}, in CHF`}
                  className="mt-3"
                >
                  <ChartContainer
                    config={categoryChartConfig}
                    className="aspect-auto w-full min-w-0"
                    style={{ height: Math.max(160, categoryData.length * 44 + 40) }}
                  >
                    <BarChart
                      data={categoryData}
                      layout="vertical"
                      margin={{ top: 4, right: 12, bottom: 4, left: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis type="number" tickFormatter={formatRappenAsChf} />
                      <YAxis
                        type="category"
                        dataKey="category"
                        width={156}
                        interval={0}
                        tick={{ fontSize: 12 }}
                      />
                      <Tooltip formatter={(value) => formatRappenAsChf(value)} />
                      <Bar
                        isAnimationActive={false}
                        dataKey="total_rappen"
                        fill="var(--color-total_rappen)"
                        name="Ausgaben"
                      >
                        {categoryData.map((entry) => (
                          <Cell
                            key={entry.category}
                            fill={
                              entry.unassigned
                                ? 'var(--color-unassigned)'
                                : 'var(--color-total_rappen)'
                            }
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ChartContainer>
                </div>
              )}
              {monthlyReport.data && unassigned !== 0 && (
                <p className="mt-3 text-sm text-gray-600">
                  {unassigned > 0
                    ? `«${UNASSIGNED_LABEL}» sind Beträge, die keiner erkannten Position zugeordnet werden konnten.`
                    : `«${DEVIATION_LABEL}» gleicht aus, dass die erkannten Positionen mehr ergeben als die Belegtotale, etwa wegen nicht erkannter Rabatte.`}{' '}
                  Zusammen ergeben die Balken die Gesamtausgaben von{' '}
                  {formatChf(monthlyReport.data.total_rappen)}.
                </p>
              )}
            </CardContent>
          </Card>
        </section>

        <section aria-labelledby="store-spending">
          <Card>
            <CardContent className="space-y-3">
              <CardTitle id="store-spending">Ausgaben nach Supermarkt</CardTitle>
              {monthlyReport.isPending ? (
                <p className="mt-2 text-sm text-gray-600">Supermarktauswertung wird geladen…</p>
              ) : monthlyReport.isError ? (
                <p className="mt-2 text-sm text-red-600">
                  {reportErrorMessage(monthlyReport.error)}
                </p>
              ) : storeData.length === 0 ? (
                <p className="mt-2 text-sm text-gray-600">
                  Für {displayedMonth} liegen keine Auswertungsdaten vor.
                </p>
              ) : (
                <div
                  role="img"
                  aria-label={`Ausgaben nach Supermarkt für ${displayedMonth}, in CHF`}
                  className="mt-3"
                >
                  <ChartContainer
                    config={storeChartConfig}
                    className="aspect-auto w-full min-w-0"
                    style={{ height: Math.max(160, storeData.length * 44 + 40) }}
                  >
                    <BarChart
                      data={storeData}
                      layout="vertical"
                      margin={{ top: 4, right: 12, bottom: 4, left: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis type="number" tickFormatter={formatRappenAsChf} />
                      <YAxis
                        type="category"
                        dataKey="store"
                        width={156}
                        interval={0}
                        tick={{ fontSize: 12 }}
                      />
                      <Tooltip formatter={(value) => formatRappenAsChf(value)} />
                      <Bar
                        isAnimationActive={false}
                        dataKey="total_rappen"
                        fill="var(--color-total_rappen)"
                        name="Ausgaben"
                      />
                    </BarChart>
                  </ChartContainer>
                </div>
              )}
            </CardContent>
          </Card>
        </section>

        <section aria-labelledby="receipt-list">
          <Card>
            <CardContent className="space-y-3">
              <CardTitle id="receipt-list">Kassenzettel</CardTitle>
              <p className="mt-1 text-sm text-gray-600">
                Alle Kassenzettel im {displayedMonth}. Nur verarbeitete zählen in die Auswertung.
              </p>
              {receiptList.isPending ? (
                <p role="status" className="mt-2 text-sm text-gray-600">
                  Kassenzettel werden geladen…
                </p>
              ) : receiptList.isError || receiptList.data === null ? (
                <p role={receiptRows ? 'status' : 'alert'} className="mt-2 text-sm text-red-600">
                  {receiptRows
                    ? 'Die Kassenzettel konnten nicht aktualisiert werden.'
                    : 'Die Kassenzettel konnten nicht geladen werden.'}
                </p>
              ) : null}
              {receiptRows?.length === 0 && (
                <p className="mt-2 text-sm text-gray-600">Keine Kassenzettel in diesem Monat.</p>
              )}
              {receiptRows && receiptRows.length > 0 && (
                <div className="mt-3">
                  <ReceiptRows householdId={householdId} receipts={receiptRows} />
                </div>
              )}
            </CardContent>
          </Card>
        </section>
      </div>
    </main>
  );
}
