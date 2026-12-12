import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { ShieldCheck, Save, Users, RefreshCw } from 'lucide-react';
import api from '../api/axios';

function formatRole(role) {
  return String(role || '')
    .toLowerCase()
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function formatPermission(permission) {
  return String(permission || '').replace('.', ' · ');
}

export default function RegistrarAccessSettings() {
  const [config, setConfig] = useState(null);
  const [matrix, setMatrix] = useState({});
  const [assignments, setAssignments] = useState({});
  const [loading, setLoading] = useState(true);
  const [savingMatrix, setSavingMatrix] = useState(false);
  const [savingUserId, setSavingUserId] = useState(null);

  const fetchConfig = async () => {
    setLoading(true);
    try {
      const res = await api.get('/registrar/permissions');
      const data = res.data?.data || {};
      setConfig(data);
      setMatrix(data.matrix || {});
      setAssignments(Object.fromEntries(
        (data.users || []).map((user) => [user.id, user.registrarRole || 'SENIOR_REGISTRAR']),
      ));
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to load registrar access settings');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchConfig();
  }, []);

  const togglePermission = (role, permission, checked) => {
    setMatrix((previous) => {
      const current = new Set(previous[role] || []);
      if (checked) current.add(permission);
      else current.delete(permission);
      return { ...previous, [role]: [...current] };
    });
  };

  const saveMatrix = async () => {
    setSavingMatrix(true);
    try {
      const res = await api.put('/registrar/permissions', { permissions: matrix });
      const savedMatrix = res.data?.data?.matrix || matrix;
      setMatrix(savedMatrix);
      setConfig((previous) => ({ ...previous, matrix: savedMatrix }));
      toast.success('Registrar permissions saved.');
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to save registrar permissions');
    } finally {
      setSavingMatrix(false);
    }
  };

  const saveAssignment = async (user) => {
    setSavingUserId(user.id);
    try {
      await api.put(`/registrar/users/${user.id}/registrar-role`, {
        registrarRole: assignments[user.id],
      });
      setConfig((previous) => ({
        ...previous,
        users: (previous.users || []).map((candidate) => (
          candidate.id === user.id
            ? { ...candidate, registrarRole: assignments[user.id] }
            : candidate
        )),
      }));
      toast.success(`Updated ${user.name} to ${formatRole(assignments[user.id])}.`);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to assign registrar role');
    } finally {
      setSavingUserId(null);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 px-6 py-10">
        <div className="mx-auto max-w-6xl space-y-4">
          <div className="h-10 w-72 rounded-xl bg-slate-200 animate-pulse" />
          <div className="h-96 rounded-2xl bg-white border border-slate-200 animate-pulse" />
        </div>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="min-h-screen bg-slate-50 px-6 py-10">
        <div className="mx-auto max-w-3xl rounded-2xl bg-white border border-slate-200 p-8 text-center">
          <p className="font-semibold text-slate-800">Registrar access settings are unavailable.</p>
          <button
            type="button"
            onClick={fetchConfig}
            className="mt-4 inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700"
          >
            <RefreshCw className="h-4 w-4" /> Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-12">
      <main className="mx-auto max-w-6xl px-6 py-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-brand-700">
              <ShieldCheck className="h-4 w-4" /> Admin access control
            </p>
            <h1 className="mt-2 text-3xl font-black text-slate-950">Registrar Roles & Permissions</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
              Assign registrar sub-roles and configure which registrar actions each role may perform.
              Admin accounts always retain full access.
            </p>
          </div>
          <button
            type="button"
            onClick={saveMatrix}
            disabled={savingMatrix}
            className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:cursor-wait disabled:opacity-60"
          >
            <Save className="h-4 w-4" /> {savingMatrix ? 'Saving…' : 'Save permissions'}
          </button>
        </div>

        <section className="mt-8 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-6 py-4">
            <h2 className="text-base font-bold text-slate-900">Permission matrix</h2>
            <p className="mt-1 text-sm text-slate-500">Changes apply to subsequent registrar API requests.</p>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-[900px] w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50">
                  <th className="px-6 py-3 text-xs font-bold uppercase tracking-wider text-slate-500">Permission</th>
                  {(config.roles || []).map((role) => (
                    <th key={role} className="px-4 py-3 text-center text-xs font-bold uppercase tracking-wider text-slate-500">
                      {formatRole(role)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(config.permissions || []).map((permission) => (
                  <tr key={permission} className="hover:bg-slate-50/70">
                    <td className="px-6 py-3 font-semibold text-slate-800">{formatPermission(permission)}</td>
                    {(config.roles || []).map((role) => (
                      <td key={`${role}-${permission}`} className="px-4 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={(matrix[role] || []).includes(permission)}
                          onChange={(event) => togglePermission(role, permission, event.target.checked)}
                          aria-label={`${formatRole(role)} can ${formatPermission(permission)}`}
                          className="h-4 w-4 rounded border-slate-300 text-brand-700 focus:ring-brand-500"
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mt-8 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-6 py-4">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
              <Users className="h-5 w-5 text-brand-700" /> Registrar assignments
            </h2>
            <p className="mt-1 text-sm text-slate-500">Existing accounts without a sub-role are treated as Senior Registrar.</p>
          </div>
          <div className="divide-y divide-slate-100">
            {(config.users || []).map((user) => (
              <div key={user.id} className="flex flex-col gap-3 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate font-semibold text-slate-900">{user.name}</p>
                  <p className="truncate text-sm text-slate-500">{user.institutionalEmail}</p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={assignments[user.id] || 'SENIOR_REGISTRAR'}
                    onChange={(event) => setAssignments((previous) => ({
                      ...previous,
                      [user.id]: event.target.value,
                    }))}
                    aria-label={`Registrar role for ${user.name}`}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-800 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
                  >
                    {(config.roles || []).map((role) => (
                      <option key={role} value={role}>{formatRole(role)}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => saveAssignment(user)}
                    disabled={savingUserId === user.id || assignments[user.id] === user.registrarRole}
                    className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {savingUserId === user.id ? 'Saving…' : 'Assign'}
                  </button>
                </div>
              </div>
            ))}
            {(config.users || []).length === 0 && (
              <p className="px-6 py-8 text-sm text-slate-500">No registrar users found.</p>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
