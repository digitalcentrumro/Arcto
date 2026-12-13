import type { ReactNode } from 'react';

/** Line icons for the presentation page (24px grid, 1.6 stroke, currentColor). Always decorative: the text names them. */
function Icon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <svg className={className ? `ms-icon ${className}` : 'ms-icon'} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export const PercentIcon = () => <Icon><path d="M19 5 5 19" /><circle cx="7" cy="7" r="2.5" /><circle cx="17" cy="17" r="2.5" /></Icon>;
export const WalletIcon = () => <Icon><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3" /><path d="M4 7.5v10A1.5 1.5 0 0 0 5.5 19H20V8H6.5A2.5 2.5 0 0 1 4 5.5" /><circle cx="16.2" cy="13.5" r="1.1" fill="currentColor" stroke="none" /></Icon>;
export const GiftIcon = () => <Icon><path d="M4 11h16v9H4zM3 7h18v4H3zM12 7v13" /><path d="M12 7C10.5 4 7 4 7 5.8 7 7 9 7 12 7Zm0 0c1.5-3 5-3 5-1.2C17 7 15 7 12 7Z" /></Icon>;
export const KeyIcon = () => <Icon><circle cx="8" cy="15" r="4" /><path d="m11 12 8-8M16 7l2.5 2.5M14 9l2 2" /></Icon>;
export const ShieldIcon = () => <Icon><path d="M12 3 5 6v5.5c0 4.3 3 7.6 7 9.5 4-1.9 7-5.2 7-9.5V6l-7-3Z" /><path d="m9 12 2.2 2.2L15.5 10" /></Icon>;
export const ExportIcon = () => <Icon><path d="M12 15V4M8 8l4-4 4 4" /><path d="M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13" /></Icon>;
export const ArrowRight = () => <Icon className="ms-icon-arrow"><path d="M5 12h13M13 6.5 18.5 12 13 17.5" /></Icon>;
export const ArrowUpRight = () => <Icon className="ms-icon-arrow"><path d="M7 17 17 7M8.5 7H17v8.5" /></Icon>;
export const MailIcon = () => <Icon><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m4 7 8 6 8-6" /></Icon>;
export const TapIcon = () => <Icon><path d="M12 4v4M5.6 6.6l2.1 2.1M18.4 6.6l-2.1 2.1" /><path d="M10 21v-6.5a2 2 0 1 1 4 0V21M8 21h8" /></Icon>;
export const UsersIcon = () => <Icon><circle cx="9" cy="9" r="3.2" /><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6" /><path d="M15.5 6.2a3 3 0 0 1 0 5.6M17 14.6c1.9.5 3.1 2 3.5 4.4" /></Icon>;
export const PlusIcon = () => <Icon className="ms-icon-plus"><path d="M12 5v14M5 12h14" /></Icon>;
export const XLogo = () => (
  <svg className="ms-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path fill="currentColor" d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.33l4.37 5.78L17.75 3Zm-1.08 16.18h1.7L7.4 4.73H5.58l11.09 14.45Z" />
  </svg>
);
