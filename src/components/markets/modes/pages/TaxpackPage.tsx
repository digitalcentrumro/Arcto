import type { ModePageProps } from '../index';
import HistoryPage from '../../../history/HistoryPage';

/** Tax pack (Account group): v2 lives in History (/history?tab=tax). Its old address moves there first; this only opens it. */
export default function TaxpackPage({ onNavigate }: ModePageProps) {
  return <HistoryPage onNavigate={onNavigate} initialTab="tax" />;
}
