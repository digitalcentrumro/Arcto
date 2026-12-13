import type { ModePageProps } from '../index';
import HistoryPage from '../../../history/HistoryPage';

/** Logbook (Account group): v2 lives in History (/history). Its old address moves there first; this only opens History. */
export default function LogbookPage({ onNavigate }: ModePageProps) {
  return <HistoryPage onNavigate={onNavigate} initialTab="trades" />;
}
