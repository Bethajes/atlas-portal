import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Bell, CheckCheck, ChevronRight } from 'lucide-react';
import api from '../api/axios';
import StudentPortalLayout from '../components/StudentPortalLayout';

const TYPE_STYLES = {
  INFO: 'bg-brand-50 text-brand-700 border-brand-200',
  SUCCESS: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  WARNING: 'bg-amber-50 text-amber-700 border-amber-200',
  ERROR: 'bg-red-50 text-red-700 border-red-200',
};

function formatDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export default function StudentNotifications() {
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('all');
  const [markingAll, setMarkingAll] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api.get('/users/notifications', { params: { limit: 100 } });
        if (!cancelled) setNotifications(Array.isArray(res.data?.data) ? res.data.data : []);
      } catch {
        if (!cancelled) toast.error('Failed to load notifications');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const unreadCount = useMemo(() => notifications.filter((n) => !n.isRead).length, [notifications]);
  const visible = useMemo(
    () => (filter === 'unread' ? notifications.filter((n) => !n.isRead) : notifications),
    [notifications, filter],
  );

  const markRead = async (notification) => {
    if (!notification.isRead) {
      try {
        await api.put(`/users/notifications/${notification.id}/read`);
        setNotifications((prev) => prev.map((n) => (n.id === notification.id ? { ...n, isRead: true } : n)));
      } catch {
        toast.error('Failed to mark notification as read');
        return;
      }
    }
    if (notification.link && notification.link.startsWith('/')) {
      navigate(notification.link);
    }
  };

  const markAllRead = async () => {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      await api.put('/users/notifications/read-all');
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      toast.success('All notifications marked as read.');
    } catch {
      toast.error('Failed to mark notifications as read');
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <StudentPortalLayout title="Notifications" subtitle="All of your portal alerts in one place">
      <div className="max-w-3xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition ${filter === 'all' ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'}`}
            >
              All ({notifications.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('unread')}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition ${filter === 'unread' ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'}`}
            >
              Unread ({unreadCount})
            </button>
          </div>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={markAllRead}
              disabled={markingAll}
              className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-700 disabled:opacity-60 disabled:cursor-wait"
            >
              <CheckCheck className="w-4 h-4" /> {markingAll ? 'Marking…' : 'Mark all read'}
            </button>
          )}
        </div>

        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          {loading ? (
            <div className="space-y-3 p-6">
              {[0, 1, 2].map((i) => <div key={i} className="h-16 rounded-xl bg-slate-100 animate-pulse" />)}
            </div>
          ) : visible.length === 0 ? (
            <div className="p-14 text-center">
              <Bell className="mx-auto mb-3 h-10 w-10 text-slate-200" />
              <p className="text-sm font-semibold text-slate-700">
                {filter === 'unread' ? 'No unread notifications.' : 'No notifications yet.'}
              </p>
              <p className="mt-1 text-xs text-slate-400">Registration, grade, payment, and account alerts will appear here.</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {visible.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => markRead(n)}
                  className={`flex w-full items-start gap-3 px-5 py-4 text-left transition ${n.isRead ? 'hover:bg-slate-50' : 'bg-brand-50/50 hover:bg-brand-50'}`}
                >
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.isRead ? 'bg-slate-300' : 'bg-brand-600'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className={`text-sm font-semibold ${n.isRead ? 'text-slate-600' : 'text-slate-900'}`}>{n.title}</span>
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${TYPE_STYLES[n.type] || TYPE_STYLES.INFO}`}>
                        {n.type || 'INFO'}
                      </span>
                    </span>
                    <span className="mt-0.5 block text-sm text-slate-600">{n.message}</span>
                    <span className="mt-1 block text-xs text-slate-400">{formatDateTime(n.createdAt)}</span>
                  </span>
                  {n.link && <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-slate-400" />}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </StudentPortalLayout>
  );
}
