'use client';
import { useState, useEffect, Suspense } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import Box from '@mui/material/Box';
import AppBar from '@mui/material/AppBar';
import Toolbar from '@mui/material/Toolbar';
import Typography from '@mui/material/Typography';
import IconButton from '@mui/material/IconButton';
import Drawer from '@mui/material/Drawer';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import Divider from '@mui/material/Divider';
import Tooltip from '@mui/material/Tooltip';
import useMediaQuery from '@mui/material/useMediaQuery';
import { alpha, useTheme } from '@mui/material/styles';
import MenuIcon from '@mui/icons-material/Menu';
import MenuOpenIcon from '@mui/icons-material/MenuOpen';
import ParkIcon from '@mui/icons-material/Park';
import LandscapeIcon from '@mui/icons-material/Landscape';
import MenuBookIcon from '@mui/icons-material/MenuBook';
import CalendarMonthIcon from '@mui/icons-material/CalendarMonth';
import GradeIcon from '@mui/icons-material/Grade';
import QuizIcon from '@mui/icons-material/Quiz';
import TaskAltIcon from '@mui/icons-material/TaskAlt';
import TuneIcon from '@mui/icons-material/Tune';
import HistoryIcon from '@mui/icons-material/History';
import SearchIcon from '@mui/icons-material/Search';
import TimelineIcon from '@mui/icons-material/Timeline';
import LogoutIcon from '@mui/icons-material/Logout';
import AccountCircleIcon from '@mui/icons-material/AccountCircle';
import Button from '@mui/material/Button';
import dynamic from 'next/dynamic';
import CircularProgress from '@mui/material/CircularProgress';

// Both are conditionally rendered (SetupWizard: only for a first-time/
// incomplete setup; LoginScreen: only when logged out) but AppShell wraps
// EVERY route, so importing them eagerly shipped their JS on every single
// page load regardless of whether either was ever shown. Deferring them to
// separate chunks — fetched only when actually needed — was one of the
// highest-value trims found in a JS-coverage audit (~40% of shipped JS was
// unused per page). LoginScreen still needs `ssr: true` (default) since an
// anonymous visit should render it on the server, not flash blank first.
// ssr:false — SetupWizard is mounted unconditionally with `open={wizardOpen}`
// (so MUI's own close transition still plays), so with the default ssr:true
// its chunk would still ship as part of every page's hydration bundle even
// though it renders nothing until opened. ssr:false defers the fetch to
// after hydration instead, with zero visual difference (Modal already
// renders null while closed either way).
const SetupWizard = dynamic(() => import('@/components/SetupWizard'), { ssr: false });
const SearchDialog = dynamic(() => import('@/components/SearchDialog'), { ssr: false });
const OutageScreen = dynamic(() => import('@/components/OutageScreen'));
const LoginScreen = dynamic(() => import('@/components/LoginScreen'), {
  // Only matters for a client-side-only mount (e.g. right after Sign Out,
  // with no fresh server render to source HTML from) — the far more common
  // case, a fresh/anonymous page load, is still fully server-rendered.
  loading: () => (
    <Box sx={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'background.default' }}>
      <CircularProgress />
    </Box>
  ),
});
import SaveStatusIndicator, { SaveStatusIcon } from '@/components/SaveStatusIndicator';
import GlobalShortcuts from '@/components/GlobalShortcuts';
import { pausePush, resumePush } from '@/lib/pushClient';
import OfflineSupport from '@/components/OfflineSupport';
import KeyboardShortcutsModal from '@/components/KeyboardShortcutsModal';
import { clearClientCache, clearOfflineCopy, apiGet, prefetchAppData, useIOSKeyboardScrollFix } from '@/lib/hooks';

const DRAWER_WIDTH   = 256;
const COLLAPSED_WIDTH = 64;
const COLLAPSE_KEY   = 'canopy-sidebar-collapsed';
// Set while this browser is signed in (it says nothing about who), so data is
// only requested ahead of the sign-in check when it will probably succeed.
const SIGNED_IN_KEY  = 'canopy-signed-in';
const PREFETCH_PATHS = ['/', '/schedule'];

interface NavItem {
  label: string;
  icon: React.ReactNode;
  path: string;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Dashboard', icon: <LandscapeIcon />,     path: '/' },
  { label: 'Classes',   icon: <MenuBookIcon />,       path: '/classes' },
  { label: 'Schedule',  icon: <CalendarMonthIcon />, path: '/schedule' },
  { label: 'Grades',    icon: <GradeIcon />,          path: '/grades' },
  { label: 'Exams',     icon: <QuizIcon />,           path: '/exams' },
  { label: 'Tasks',     icon: <TaskAltIcon />,        path: '/tasks' },
  { label: 'Settings',  icon: <TuneIcon />,           path: '/settings' },
];

function isNavItemActive(item: NavItem, pathname: string, currentTab: string | null): boolean {
  if (item.path === '/') return pathname === '/';
  const [itemPath, itemQuery] = item.path.split('?');
  if (!pathname.startsWith(itemPath)) return false;
  if (itemQuery) {
    const itemTab = new URLSearchParams(itemQuery).get('tab');
    return currentTab === itemTab;
  }
  const siblingClaimsTab = NAV_ITEMS.some((other) => {
    if (other === item) return false;
    const [otherPath, otherQuery] = other.path.split('?');
    if (otherPath !== itemPath || !otherQuery) return false;
    const otherTab = new URLSearchParams(otherQuery).get('tab');
    return otherTab === currentTab;
  });
  return !siblingClaimsTab;
}

function NavListInner({
  onItemClick,
  collapsed,
}: {
  onItemClick: (path: string) => void;
  collapsed: boolean;
}) {
  const pathname    = usePathname();
  const searchParams = useSearchParams();
  const currentTab  = searchParams.get('tab');

  return (
    <List sx={{ px: collapsed ? 0.5 : 1, pt: 1 }}>
      {NAV_ITEMS.map((item) => {
        const isActive = isNavItemActive(item, pathname, currentTab);
        const btn = (
          <ListItemButton
            key={item.label}
            selected={isActive}
            onClick={() => onItemClick(item.path)}
            sx={{
              mb: 0.5,
              justifyContent: collapsed ? 'center' : 'flex-start',
              px: collapsed ? 1 : 2,
              minHeight: 44,
            }}
          >
            <ListItemIcon
              sx={{
                minWidth: collapsed ? 0 : 40,
                color: isActive ? 'primary.main' : 'text.secondary',
                justifyContent: 'center',
              }}
            >
              {item.icon}
            </ListItemIcon>
            {!collapsed && (
              <ListItemText
                primary={item.label}
                slotProps={{ primary: { sx: { fontSize: '0.875rem', fontWeight: isActive ? 600 : 400 } } }}
              />
            )}
          </ListItemButton>
        );
        return collapsed ? (
          <Tooltip key={item.label} title={item.label} placement="right">
            {btn}
          </Tooltip>
        ) : btn;
      })}
    </List>
  );
}

function NavListFallback({
  onItemClick,
  collapsed,
}: {
  onItemClick: (path: string) => void;
  collapsed: boolean;
}) {
  return (
    <List sx={{ px: collapsed ? 0.5 : 1, pt: 1 }}>
      {NAV_ITEMS.map((item) => (
        <ListItemButton
          key={item.label}
          onClick={() => onItemClick(item.path)}
          sx={{
            mb: 0.5,
            justifyContent: collapsed ? 'center' : 'flex-start',
            px: collapsed ? 1 : 2,
            minHeight: 44,
          }}
        >
          <ListItemIcon
            sx={{
              minWidth: collapsed ? 0 : 40,
              color: 'text.secondary',
              justifyContent: 'center',
            }}
          >
            {item.icon}
          </ListItemIcon>
          {!collapsed && (
            <ListItemText
              primary={item.label}
              slotProps={{ primary: { sx: { fontSize: '0.875rem' } } }}
            />
          )}
        </ListItemButton>
      ))}
    </List>
  );
}

function PageEnter({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <Box
      key={pathname}
      sx={{ animation: 'fadeInUp 0.22s cubic-bezier(0.0, 0, 0.2, 1) both', willChange: 'transform, opacity' }}
    >
      {children}
    </Box>
  );
}

type CurrentUser = { id: string; username: string; role: string };

/** The app's outline, shown (and server-rendered) while sign-in is checked. */
function LoadingFrame() {
  return (
    <Box sx={{ display: 'flex', minHeight: '100vh', bgcolor: 'background.default' }}>
      <Box sx={{ display: { xs: 'none', md: 'block' }, width: DRAWER_WIDTH, flexShrink: 0, borderRight: 1, borderColor: 'divider' }}>
        <Toolbar sx={{ gap: 1, px: 1.5, minHeight: 64 }}>
          <ParkIcon sx={{ color: 'primary.main', fontSize: 28 }} />
          <Typography variant="h6" sx={{ fontWeight: 600, color: 'primary.main' }}>Canopy</Typography>
        </Toolbar>
        <Divider />
      </Box>
      <Box sx={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <CircularProgress aria-label="Loading" />
      </Box>
    </Box>
  );
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const theme   = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed]   = useState(false);
  const router  = useRouter();

  // AppShell wraps every route, so this is the one place needed to keep a
  // focused text field visible above the iOS keyboard app-wide.
  useIOSKeyboardScrollFix();

  useEffect(() => {
    const stored = localStorage.getItem(COLLAPSE_KEY);
    if (stored === 'true') setCollapsed(true);
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem(COLLAPSE_KEY, String(next));
      return next;
    });
  };

  // Resolved client-side. `null` = still checking, `false` = confirmed
  // logged out. Deliberately NOT resolved server-side in the root layout —
  // that was tried and reverted because a dynamic API call (cookies()) in
  // the layout that wraps every route forces the whole app out of the
  // Router Cache, so every client-side navigation (not just first load)
  // has to hit the server fresh. This client check runs once per full page
  // load (AppShell persists across SPA navigation), so it doesn't repeat.
  const [currentUser, setCurrentUser] = useState<CurrentUser | null | false | 'outage'>(null);

  useEffect(() => {
    if (localStorage.getItem(SIGNED_IN_KEY) && PREFETCH_PATHS.includes(window.location.pathname)) prefetchAppData();
    // apiGet — shares the cache/dedup layer with any other apiGet('/api/auth')
    // caller mounting around the same tick (e.g. the Settings page's own
    // currentUserId lookup), so this doesn't fire as a separate request.
    apiGet<{ user: CurrentUser | null }>('/api/auth')
      .then((data) => {
        if (data.user) {
          localStorage.setItem(SIGNED_IN_KEY, '1');
          resumePush(data.user.id).catch(() => {});
        } else {
          pausePush().catch(() => {});
          localStorage.removeItem(SIGNED_IN_KEY);
          clearOfflineCopy(); // signed out elsewhere, or the session expired
        }
        setCurrentUser(data.user ?? false);
      })
      .catch((e: unknown) => {
        // 503 = the database is unreachable; a network failure means we can't
        // reach Canopy at all. Either way, don't show a misleading login form.
        const msg = e instanceof Error ? e.message : '';
        setCurrentUser(/503|Failed to fetch|NetworkError|Load failed/i.test(msg) ? 'outage' : false);
      });
  }, []);

  const handleNavClick = (path: string) => {
    router.push(path);
    if (isMobile) setMobileOpen(false);
  };

  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardRequired, setWizardRequired] = useState(false);

  useEffect(() => {
    const handler = () => setWizardOpen(true);
    window.addEventListener('open-setup-wizard', handler);
    return () => window.removeEventListener('open-setup-wizard', handler);
  }, []);

  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useEffect(() => {
    const handler = () => setShortcutsOpen(true);
    window.addEventListener('open-keyboard-shortcuts', handler);
    return () => window.removeEventListener('open-keyboard-shortcuts', handler);
  }, []);

  useEffect(() => {
    if (!currentUser) return;
    // apiGet — shares the cache/dedup layer with the Settings page's own
    // health check (refreshLiveHealth), which often mounts around the same
    // tick when a user lands directly on /settings.
    apiGet<{ ok: boolean }>('/api/setup/health')
      .then((data) => {
        if (!data.ok && !localStorage.getItem('sp-wizard-dismissed')) {
          setWizardOpen(true);
        }
      })
      .catch(() => {});
  }, [currentUser]);

  const doLogout = async () => {
    await pausePush().catch(() => {});
    await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'logout' }),
    }).catch(() => {});
    clearClientCache();
    clearOfflineCopy();
    localStorage.removeItem(SIGNED_IN_KEY);
    setCurrentUser(false);
    router.push('/');
  };

  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    const handler = () => setSearchOpen(true);
    window.addEventListener('open-search', handler);
    return () => window.removeEventListener('open-search', handler);
  }, []);

  if (currentUser === null)  return <LoadingFrame />;
  if (currentUser === 'outage') return <OutageScreen onRecovered={(user) => setCurrentUser(user ?? false)} />;
  if (currentUser === false) return (
    <LoginScreen
      onLogin={(user, isNew) => {
        localStorage.setItem(SIGNED_IN_KEY, '1');
        resumePush(user.id).catch(() => {});
        if (window.location.pathname === '/') prefetchAppData();
        setCurrentUser(user);
        if (isNew && user.role !== 'admin') {
          setWizardRequired(true);
          setWizardOpen(true);
        }
        if (user.role === 'admin') router.push('/admin');
      }}
    />
  );

  // Admin gets a minimal shell — no student data, no wizard, just the admin page.
  if (currentUser.role === 'admin') {
    return (
      <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
        <Box component="main" sx={{ p: { xs: 2, sm: 3 } }}>
          {children}
        </Box>
        <Box sx={{ position: 'fixed', bottom: 16, right: 16, display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <SaveStatusIndicator dense />
          <Button variant="outlined" size="small" onClick={doLogout} startIcon={<LogoutIcon />}>
            Sign Out
          </Button>
        </Box>
      </Box>
    );
  }

  const drawerWidth = isMobile ? DRAWER_WIDTH : collapsed ? COLLAPSED_WIDTH : DRAWER_WIDTH;

  // Sidebar header brand area — subtle tint using primary color. Dark mode
  // stays lighter-touch than light mode since it's layered on top of the
  // drawer's own primary-tinted background (see MuiDrawer in theme.ts) —
  // stacking two full-strength tints reads as an overly heavy wash.
  const headerBg = alpha(theme.palette.primary.main, theme.palette.mode === 'light' ? 0.06 : 0.07);

  const drawerContent = (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* Header */}
      <Toolbar
        sx={{
          gap: 1,
          justifyContent: collapsed && !isMobile ? 'center' : 'flex-start',
          px: collapsed && !isMobile ? 0.5 : 1.5,
          minHeight: 64,
          background: headerBg,
          transition: 'background 0.3s',
        }}
      >
        {!isMobile ? (
          <>
            <Tooltip title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} placement="right">
              <IconButton onClick={toggleCollapsed} size="small" sx={{ color: 'text.secondary' }}>
                {collapsed ? <MenuIcon /> : <MenuOpenIcon />}
              </IconButton>
            </Tooltip>
            {!collapsed && (
              <>
                <ParkIcon sx={{ color: 'primary.main', fontSize: 26, flexShrink: 0 }} />
                <Typography variant="h6" noWrap sx={{ fontWeight: 600, color: 'primary.main', flex: 1, letterSpacing: '-0.3px' }}>
                  Canopy
                </Typography>
              </>
            )}
          </>
        ) : (
          <>
            <ParkIcon sx={{ color: 'primary.main', fontSize: 28, flexShrink: 0 }} />
            <Typography variant="h6" noWrap sx={{ fontWeight: 600, color: 'primary.main', flex: 1, letterSpacing: '-0.3px' }}>
              Canopy
            </Typography>
          </>
        )}
      </Toolbar>

      <Divider />

      <Box sx={{ px: collapsed && !isMobile ? 0.5 : 1, pt: 1 }}>
        <ListItemButton
          aria-label="Search"
          onClick={() => { setSearchOpen(true); setMobileOpen(false); }}
          sx={{ justifyContent: collapsed && !isMobile ? 'center' : 'flex-start', px: collapsed && !isMobile ? 1 : 2, minHeight: 44 }}
        >
          <ListItemIcon sx={{ minWidth: collapsed && !isMobile ? 0 : 40, color: 'text.secondary', justifyContent: 'center' }}>
            <SearchIcon />
          </ListItemIcon>
          {(!collapsed || isMobile) && <ListItemText primary="Search" slotProps={{ primary: { sx: { fontSize: '0.875rem' } } }} />}
        </ListItemButton>
      </Box>

      {/* Nav items */}
      <Box sx={{ flex: 1, overflow: 'auto' }}>
        <Suspense fallback={<NavListFallback onItemClick={handleNavClick} collapsed={collapsed && !isMobile} />}>
          <NavListInner onItemClick={handleNavClick} collapsed={collapsed && !isMobile} />
        </Suspense>
      </Box>

      <Divider />

      {/* Bottom: user + logout */}
      <List sx={{ px: collapsed && !isMobile ? 0.5 : 1, pb: 0.5 }}>
        {collapsed && !isMobile ? (
          <>
            <Tooltip title={currentUser.username} placement="right">
              <ListItemButton disabled sx={{ justifyContent: 'center', px: 1, minHeight: 44, opacity: 0.7 }}>
                <ListItemIcon sx={{ minWidth: 0, justifyContent: 'center', color: 'text.secondary' }}>
                  <AccountCircleIcon />
                </ListItemIcon>
              </ListItemButton>
            </Tooltip>
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 0.5 }}>
              <SaveStatusIcon />
            </Box>
          </>
        ) : (
          <ListItemButton disabled sx={{ borderRadius: 1, opacity: 0.7 }}>
            <ListItemIcon sx={{ minWidth: 40, color: 'text.secondary' }}>
              <AccountCircleIcon />
            </ListItemIcon>
            <ListItemText
              primary={currentUser.username}
              secondary={<SaveStatusIndicator />}
              slotProps={{
                primary: { sx: { fontSize: '0.875rem', fontWeight: 500 } },
                secondary: { component: 'div', sx: { mt: 0.25 } },
              }}
            />
          </ListItemButton>
        )}

        {collapsed && !isMobile ? (
          <Tooltip title="Sign Out" placement="right">
            <ListItemButton onClick={doLogout} sx={{ justifyContent: 'center', px: 1, minHeight: 44 }}>
              <ListItemIcon sx={{ minWidth: 0, justifyContent: 'center', color: 'text.secondary' }}>
                <LogoutIcon />
              </ListItemIcon>
            </ListItemButton>
          </Tooltip>
        ) : (
          <ListItemButton onClick={doLogout} sx={{ borderRadius: 1 }}>
            <ListItemIcon sx={{ minWidth: 40, color: 'text.secondary' }}>
              <LogoutIcon />
            </ListItemIcon>
            <ListItemText primary="Sign Out" slotProps={{ primary: { sx: { fontSize: '0.875rem' } } }} />
          </ListItemButton>
        )}
      </List>
    </Box>
  );

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      <SetupWizard
        open={wizardOpen}
        required={wizardRequired}
        onClose={() => { setWizardOpen(false); setWizardRequired(false); }}
      />
      <OfflineSupport />
      <GlobalShortcuts />
      {searchOpen && <SearchDialog onClose={() => setSearchOpen(false)} />}
      <KeyboardShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      {/* Mobile top bar */}
      {isMobile && (
        <AppBar position="fixed" sx={{ zIndex: (t) => t.zIndex.drawer + 1 }}>
          <Toolbar>
            <IconButton edge="start" onClick={() => setMobileOpen(!mobileOpen)} sx={{ mr: 1 }}>
              <MenuIcon />
            </IconButton>
            <ParkIcon sx={{ color: 'primary.main', mr: 1 }} />
            <Typography variant="h6" noWrap sx={{ fontWeight: 600, flex: 1, color: 'primary.main', letterSpacing: '-0.3px' }}>
              Canopy
            </Typography>
            <IconButton onClick={() => setSearchOpen(true)} size="small" sx={{ color: 'text.secondary', mr: 1 }} aria-label="Search">
              <SearchIcon fontSize="small" />
            </IconButton>
            <Box sx={{ mr: 1 }}>
              <SaveStatusIcon />
            </Box>
            <Tooltip title={currentUser ? `Signed in as ${currentUser.username}` : 'Sign out'}>
              <IconButton onClick={doLogout} size="small" sx={{ color: 'text.secondary' }} aria-label="Sign out">
                <LogoutIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Toolbar>
        </AppBar>
      )}

      {/* Sidebar */}
      <Box
        component="nav"
        sx={{
          width: { md: drawerWidth },
          flexShrink: { md: 0 },
          transition: theme.transitions.create('width', {
            easing: theme.transitions.easing.sharp,
            duration: theme.transitions.duration.enteringScreen,
          }),
        }}
      >
        {isMobile ? (
          <Drawer
            variant="temporary"
            open={mobileOpen}
            onClose={() => setMobileOpen(false)}
            ModalProps={{ keepMounted: true }}
            sx={{ '& .MuiDrawer-paper': { width: DRAWER_WIDTH } }}
          >
            {drawerContent}
          </Drawer>
        ) : (
          <Drawer
            variant="permanent"
            open
            sx={{
              '& .MuiDrawer-paper': {
                width: drawerWidth,
                boxSizing: 'border-box',
                overflowX: 'hidden',
                transition: theme.transitions.create('width', {
                  easing: theme.transitions.easing.sharp,
                  duration: theme.transitions.duration.enteringScreen,
                }),
              },
            }}
          >
            {drawerContent}
          </Drawer>
        )}
      </Box>

      {/* Main content */}
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          p: { xs: 2, sm: 3 },
          mt: isMobile ? '64px' : 0,
          minWidth: 0,
          bgcolor: 'background.default',
          minHeight: '100vh',
          transition: theme.transitions.create('margin', {
            easing: theme.transitions.easing.sharp,
            duration: theme.transitions.duration.enteringScreen,
          }),
        }}
      >
        <PageEnter>{children}</PageEnter>
      </Box>
    </Box>
  );
}
