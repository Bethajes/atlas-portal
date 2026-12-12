import { useState, useEffect, useCallback, createElement } from 'react';
import { motion as Motion } from 'framer-motion';
import {
  AlertTriangle, TrendingUp, Clock, BarChart3,
  RefreshCw, CheckCircle, XCircle,
} from 'lucide-react';
import api from '../../../api/axios';

const SummaryCard = ({ icon, tone, label, value, delay = 0 }) => (
  <Motion.div
    initial={{ opacity: 0, y: 20 }}
    animate={{ opacity: 1, y: 0 }}
    transition={{ delay }}
    className="bg-white p-6 rounded-lg border border-gray-200"
  >
    <div className="flex items-center">
      <div className={`p-2 rounded-lg ${tone}`}>
        {createElement(icon, { className: 'w-6 h-6' })}
      </div>
      <div className="ml-4">
        <p className="text-sm font-medium text-gray-600">{label}</p>
        <p className="text-2xl font-bold text-gray-900">{value}</p>
      </div>
    </div>
  </Motion.div>
);

export default function OptimizationDashboard({ semesterId, departmentId }) {
  const [analysis, setAnalysis] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchAnalysis = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const response = await api.get('/sections/optimization', {
        params: { semesterId, departmentId },
      });
      setAnalysis(response.data.data);
    } catch (err) {
      setAnalysis(null);
      setError(err.response?.data?.message || 'Failed to load section analysis.');
    } finally {
      setLoading(false);
    }
  }, [semesterId, departmentId]);

  useEffect(() => {
    fetchAnalysis();
  }, [fetchAnalysis]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <RefreshCw className="w-8 h-8 animate-spin text-brand-500" />
        <span className="ml-3 text-gray-600">Analyzing sections...</span>
      </div>
    );
  }

  if (error || !analysis) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-lg p-8 text-center">
        <XCircle className="w-10 h-10 text-red-500 mx-auto mb-3" />
        <p className="text-red-800 font-semibold">{error || 'Analysis unavailable.'}</p>
        <button
          type="button"
          onClick={fetchAnalysis}
          className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-bold hover:bg-red-700"
        >
          <RefreshCw className="w-4 h-4" /> Retry
        </button>
      </div>
    );
  }

  const summary = analysis.summary;

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <SummaryCard icon={BarChart3} tone="bg-brand-100 text-brand-600" label="Total Sections" value={summary.totalSections} />
        <SummaryCard icon={CheckCircle} tone="bg-green-100 text-green-600" label="Optimized" value={summary.optimizedSections} delay={0.1} />
        <SummaryCard icon={AlertTriangle} tone="bg-red-100 text-red-600" label="Issues Found" value={summary.issuesFound} delay={0.2} />
        <SummaryCard icon={TrendingUp} tone="bg-green-100 text-green-600" label="Average Utilization" value={`${summary.averageUtilization}%`} delay={0.3} />
      </div>

      {analysis.overcrowdedSections.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-lg">
          <div className="px-6 py-4 border-b border-gray-200">
            <h3 className="text-lg font-medium text-gray-900 flex items-center">
              <AlertTriangle className="w-5 h-5 text-red-500 mr-2" />
              Overcrowded Sections
            </h3>
          </div>
          <div className="divide-y divide-gray-200">
            {analysis.overcrowdedSections.map((section) => (
              <div key={section.id} className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-sm font-medium text-gray-900">{section.sectionCode}</h4>
                    <p className="text-sm text-gray-600">{section.courseTitle}</p>
                    <p className="text-xs text-gray-500">Instructor: {section.instructor}</p>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-medium text-red-600">
                      {section.enrolled}/{section.capacity} ({section.utilization}%)
                    </div>
                    <div className="w-24 bg-gray-200 rounded-full h-2 mt-1">
                      <div className="bg-red-500 h-2 rounded-full" style={{ width: '100%' }} />
                    </div>
                  </div>
                </div>
                {section.recommendations.map((rec, index) => (
                  <div key={index} className="mt-4 p-3 bg-red-50 rounded-lg">
                    <p className="text-sm text-red-800">{rec.description}</p>
                    <p className="text-xs text-red-600">{rec.impact}</p>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {analysis.underfilledSections.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-lg">
          <div className="px-6 py-4 border-b border-gray-200">
            <h3 className="text-lg font-medium text-gray-900 flex items-center">
              <BarChart3 className="w-5 h-5 text-amber-500 mr-2" />
              Underfilled Sections
            </h3>
          </div>
          <div className="divide-y divide-gray-200">
            {analysis.underfilledSections.map((section) => (
              <div key={section.id} className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-sm font-medium text-gray-900">{section.sectionCode}</h4>
                    <p className="text-sm text-gray-600">{section.courseTitle}</p>
                    <p className="text-xs text-gray-500">Instructor: {section.instructor}</p>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-medium text-amber-600">
                      {section.enrolled}/{section.capacity} ({section.utilization}%)
                    </div>
                    <div className="w-24 bg-gray-200 rounded-full h-2 mt-1">
                      <div className="bg-amber-500 h-2 rounded-full" style={{ width: `${Math.min(section.utilization, 100)}%` }} />
                    </div>
                  </div>
                </div>
                {section.recommendations.map((rec, index) => (
                  <div key={index} className="mt-4 p-3 bg-amber-50 rounded-lg">
                    <p className="text-sm text-amber-800">{rec.description}</p>
                    <p className="text-xs text-amber-600">{rec.impact}</p>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {analysis.instructorWorkload.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-lg">
          <div className="px-6 py-4 border-b border-gray-200">
            <h3 className="text-lg font-medium text-gray-900 flex items-center">
              <Clock className="w-5 h-5 text-yellow-500 mr-2" />
              Instructor Workload Issues
            </h3>
          </div>
          <div className="divide-y divide-gray-200">
            {analysis.instructorWorkload.map((instructor) => (
              <div key={instructor.instructorId} className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-sm font-medium text-gray-900">{instructor.instructorName}</h4>
                    <p className="text-xs text-gray-500">Sections: {instructor.sections.join(', ')}</p>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-medium text-red-600">
                      {instructor.totalHours}/{instructor.maxHours} hours
                    </div>
                    <div className="w-24 bg-gray-200 rounded-full h-2 mt-1">
                      <div
                        className="h-2 rounded-full bg-red-500"
                        style={{ width: `${Math.min((instructor.totalHours / instructor.maxHours) * 100, 100)}%` }}
                      />
                    </div>
                  </div>
                </div>
                {instructor.recommendations.map((rec, index) => (
                  <div key={index} className="mt-4 p-3 bg-yellow-50 rounded-lg">
                    <p className="text-sm text-yellow-800">{rec.description}</p>
                    <p className="text-xs text-yellow-600">{rec.impact}</p>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {analysis.scheduleConflicts.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-lg">
          <div className="px-6 py-4 border-b border-gray-200">
            <h3 className="text-lg font-medium text-gray-900 flex items-center">
              <XCircle className="w-5 h-5 text-red-500 mr-2" />
              Schedule Conflicts
            </h3>
          </div>
          <div className="divide-y divide-gray-200">
            {analysis.scheduleConflicts.map((conflict, index) => (
              <div key={index} className="p-6">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-sm font-medium text-gray-900">
                      {conflict.section1} vs {conflict.section2}
                    </h4>
                    <p className="text-sm text-gray-600">
                      {conflict.type === 'room_conflict' ? 'Room' : `Instructor: ${conflict.instructor}`} • Time: {conflict.time}
                    </p>
                    <p className="text-xs text-red-600">{conflict.type.replace('_', ' ').toUpperCase()}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm text-gray-600">Suggested fix:</p>
                    <p className="text-sm font-medium text-brand-600">{conflict.resolution}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {summary.issuesFound === 0 && (
        <div className="bg-green-50 border border-green-200 rounded-lg p-8 text-center">
          <CheckCircle className="w-10 h-10 text-green-600 mx-auto mb-3" />
          <p className="text-green-800 font-semibold">No section issues detected for this selection.</p>
        </div>
      )}
    </div>
  );
}
