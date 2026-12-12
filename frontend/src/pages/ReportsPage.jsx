import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ArrowLeft, Download, RefreshCw } from 'lucide-react';
import api from '../api/axios';
import downloadDocument, { readErrorMessage } from '../utils/downloadDocument';

const REPORTS = [
  { id: 'students', label: 'Students', endpoint: '/reports/students', columns: ['studentId','name','program','department','year','status','cgpa','totalCredits'] },
  { id: 'enrollments', label: 'Enrollments', endpoint: '/reports/enrollments', columns: ['semester','studentId','studentName','program','status','totalCredits','courses','isPaid'] },
  { id: 'admissions', label: 'Admissions', endpoint: '/reports/admissions', columns: ['applicationNumber','name','program','intake','status','submittedAt'] },
  { id: 'finance', label: 'Finance', endpoint: '/reports/finance', columns: ['invoiceNumber','studentId','studentName','semester','totalAmount','paidAmount','dueAmount','status'] },
  { id: 'grades', label: 'Grades', endpoint: '/reports/grades', columns: ['semester','courseCode','studentId','studentName','letterGrade','status'] },
];

export default function ReportsPage() {
  const navigate = useNavigate();
  const [reportId, setReportId] = useState('students');
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);

  const report = REPORTS.find((r) => r.id === reportId) || REPORTS[0];

  const load = async () => {
    setLoading(true);
    try {
      const [summaryResult, reportResult] = await Promise.allSettled([
        api.get('/reports/summary'),
        api.get(report.endpoint),
      ]);

      if (summaryResult.status === 'fulfilled') {
        setSummary(summaryResult.value.data?.data || null);
      } else {
        // Summary is optional; keep the report usable.
        console.error('Report summary failed:', summaryResult.reason);
        setSummary(null);
      }

      if (reportResult.status === 'fulfilled') {
        const payload = reportResult.value.data?.data;
        setRows(Array.isArray(payload?.rows) ? payload.rows : []);
      } else {
        setRows([]);
        const err = reportResult.reason;
        toast.error(err?.response?.data?.message || 'Failed to load report');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [reportId]); // eslint-disable-line react-hooks/exhaustive-deps

  const downloadCsv = async () => {
    setDownloading(true);
    try {
      await downloadDocument(`${report.endpoint}?format=csv`, `${report.id}-report.csv`);
      toast.success('Report downloaded.');
    } catch (error) {
      toast.error(await readErrorMessage(error));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-7xl mx-auto px-6 py-8 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <button type="button" onClick={() => navigate(-1)} className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900 mb-2">
              <ArrowLeft className="w-4 h-4" /> Back
            </button>
            <h1 className="text-2xl font-black text-slate-900">Reports</h1>
            <p className="text-sm text-slate-500 mt-1">Operational reports generated from live system records. Export CSV for offline analysis.</p>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={load} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50">
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </button>
            <button type="button" onClick={downloadCsv} disabled={downloading} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-700 disabled:opacity-60">
              <Download className="w-4 h-4" /> {downloading ? 'Downloading...' : 'Download CSV'}
            </button>
          </div>
        </div>

        {summary && (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              ['Students', summary.students?.total],
              ['Active', summary.students?.active],
              ['Graduated', summary.students?.graduated],
              ['Pending admissions', summary.admissions?.pending],
              ['Pending registrations', summary.registrations?.pending],
              ['Unpaid invoices', summary.finance?.unpaidInvoices],
            ].map(([label, value]) => (
              <div key={label} className="bg-white border border-slate-200 rounded-2xl p-4">
                <p className="text-xs font-bold uppercase tracking-wider text-slate-500">{label}</p>
                <p className="text-2xl font-black text-slate-900 mt-1">{value ?? 0}</p>
              </div>
            ))}
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {REPORTS.map((r) => (
                <button key={r.id} type="button" onClick={() => setReportId(r.id)} className={`px-3 py-2 rounded-lg text-sm font-semibold transition ${reportId === r.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}>
                  {r.label}
                </button>
              ))}
            </div>
            <span className="text-xs font-semibold text-slate-500">{rows.length} row(s)</span>
          </div>

          {loading ? (
            <div className="p-8 space-y-3">{[0,1,2,3].map((i) => <div key={i} className="h-10 bg-slate-100 rounded-lg animate-pulse" />)}</div>
          ) : rows.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">No records for this report.</div>
          ) : (
            <div className="overflow-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr>
                    {report.columns.map((col) => (
                      <th key={col} className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wider text-slate-500">{col}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.slice(0, 200).map((row, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/70">
                      {report.columns.map((col) => (
                        <td key={col} className="px-4 py-3 text-slate-700 whitespace-nowrap">{String(row[col] ?? '')}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length > 200 && <div className="px-4 py-3 text-xs text-slate-500 border-t border-slate-100">Showing first 200 rows. Download CSV for full report.</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
