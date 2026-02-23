import { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../../main';
import { useNotifications } from '../../hooks/useApi';
import { toggleTheme, getStoredTheme } from '../../lib/theme';

const navItems = [
  { to: '/workbench', label: 'Workbench', icon: '⚡', roles: ['all'] },
  { to: '/blueprint', label: 'Blueprint', icon: '🏗️', roles: ['tenant_admin'] },
  { to: '/dictionary', label: 'Dictionary', icon: '📖', roles: ['tenant_admin'] },
  { to: '/library', label: 'Library', icon: '🏛', roles: ['tenant_admin'] },
  { to: '/reports', label: 'Reports', icon: '📊', roles: ['tenant_admin'] },
  { to: '/admin', label: 'Admin', icon: '⚙️', roles: ['tenant_admin'] },
  { to: '/gdpr', label: 'Privacy', icon: '🛡️', roles: ['tenant_admin'] },
  { to: '/platform', label: 'Platform', icon: '🌐', roles: ['global_admin'] },
  { to: '/profile', label: 'Profile', icon: '👤', roles: ['all'] },
];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { actor, logout } = useAuth();
  const location = useLocation();
  const { data: notifData } = useNotifications(true);
  const unreadCount = notifData?.total ?? 0;
  const [isDark, setIsDark] = useState(() => getStoredTheme() === 'dark');

  // Keep local state in sync if theme changes externally
  useEffect(() => {
    setIsDark(getStoredTheme() === 'dark');
  }, []);

  const handleToggle = () => {
    const next = toggleTheme();
    setIsDark(next === 'dark');
  };

  const visibleItems = navItems.filter((item) => {
    if (item.roles.includes('all')) return true;
    if (item.roles.includes('global_admin') && actor?.is_global_admin) return true;
    if (item.roles.includes('tenant_admin') && actor?.is_tenant_admin) return true;
    return false;
  });

  return (
    <div className="flex h-screen bg-slate-50 dark:bg-gray-950">
      {/* Sidebar */}
      <aside className="w-56 bg-white dark:bg-gray-900 border-r border-slate-200 dark:border-gray-800 flex flex-col">
        <div className="p-4 border-b border-slate-200 dark:border-gray-800">
          <div className="text-blue-600 dark:text-blue-400 font-bold text-lg tracking-tight">⬡ Greenfield</div>
          <div className="text-xs text-slate-500 dark:text-slate-500 mt-0.5 truncate">{actor?.email}</div>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {visibleItems.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className={`sidebar-item ${location.pathname.startsWith(item.to) ? 'active' : ''}`}
            >
              <span>{item.icon}</span>
              <span>{item.label}</span>
            </Link>
          ))}
        </nav>

        <div className="p-3 border-t border-slate-200 dark:border-gray-800 space-y-1">
          <div className="sidebar-item">
            <span>🔔</span>
            <span>Notifications</span>
            {unreadCount > 0 && (
              <span className="ml-auto badge badge-blue">{unreadCount}</span>
            )}
          </div>
          <button onClick={logout} className="sidebar-item w-full text-left">
            <span>🚪</span>
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main area */}
      <div className="flex-1 flex flex-col min-w-0">

        {/* Top bar */}
        <header className="h-12 flex items-center justify-end px-4 gap-3 bg-white dark:bg-gray-900 border-b border-slate-200 dark:border-gray-800 shrink-0">

          {/* Page title — reads from the active nav item */}
          <span className="mr-auto text-sm font-medium text-slate-600 dark:text-slate-400">
            {navItems.find((n) => location.pathname.startsWith(n.to))?.label ?? 'Greenfield'}
          </span>

          {/* Dark / light toggle */}
          <button
            onClick={handleToggle}
            aria-label="Toggle dark mode"
            className={`
              relative inline-flex h-6 w-11 items-center rounded-full transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500
              ${isDark ? 'bg-blue-600' : 'bg-slate-300'}
            `}
          >
            {/* Track icons */}
            <span className="absolute left-1 text-[10px] select-none">☀️</span>
            <span className="absolute right-1 text-[10px] select-none">🌙</span>
            {/* Thumb */}
            <span
              className={`
                inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-200
                ${isDark ? 'translate-x-5' : 'translate-x-1'}
              `}
            />
          </button>

        </header>

        {/* Page content */}
        <main className="flex-1 overflow-auto">
          {children}
        </main>

      </div>
    </div>
  );
}
