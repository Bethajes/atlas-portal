import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import ProtectedRoute from './routes/ProtectedRoute';
import Login from './pages/Login';
import StudentDashboard from './pages/StudentDashboard';
import InstructorDashboard from './pages/InstructorDashboard';
import AdminDashboard from './pages/AdminDashboard';
import RegistrarAccessSettings from './pages/RegistrarAccessSettings';
import RegistrarDashboard from './pages/RegistrarDashboard';
import RegistrarAdmissions from './pages/RegistrarAdmissions';
import RegistrarApproval from './pages/RegistrarApproval';
import RegistrarPayments from './pages/RegistrarPayments';
import RegistrarStudents from './pages/RegistrarStudents';
import RegistrarWarnings from './pages/RegistrarWarnings';
import RegistrarExitExams from './pages/RegistrarExitExams';
import ReportsPage from './pages/ReportsPage';
import AcademicSetup from './pages/AcademicSetup';
import Apply from './pages/Apply';
import ChangePassword from './pages/ChangePassword';
import ForgotPassword from './pages/ForgotPassword';
import StudentRegistration from './pages/StudentRegistration';
import DepartmentHeadDashboard from './pages/DepartmentHeadDashboard';
import PaymentPage from './pages/PaymentPage';
import ChapaPaymentPage from './pages/ChapaPaymentPage';
import ArifPaymentPage from './pages/ArifPaymentPage';
import StudentProfile from './pages/StudentProfile';
import StudentTranscript from './pages/StudentTranscript';
import StudentNotifications from './pages/StudentNotifications';
import StudentWarnings from './pages/StudentWarnings';
import StudentExitExam from './pages/StudentExitExam';
import StudentDeficiencies from './pages/StudentDeficiencies';
import StudentTransfers from './pages/StudentTransfers';
import StudentWithdrawals from './pages/StudentWithdrawals';
import StudentReadmission from './pages/StudentReadmission';
import RegistrarTransfers from './pages/RegistrarTransfers';
import RegistrarWithdrawals from './pages/RegistrarWithdrawals';
import RegistrarReadmissions from './pages/RegistrarReadmissions';


// Auto-redirect to the right portal based on role
function RoleRedirect() {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (user.isFirstLogin) return <Navigate to="/change-password" replace />;
  const routes = {
    STUDENT: '/dashboard',
    INSTRUCTOR: '/instructor',
    ADMIN: '/admin',
    REGISTRAR: '/registrar',
  };
  return <Navigate to={routes[user.role] || '/login'} replace />;
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <Toaster position="top-right" toastOptions={{ duration: 4000 }} />
      <BrowserRouter>
        <Routes>
          <Route path="/dashboard/department-head" element={
            <ProtectedRoute allowedRoles={['INSTRUCTOR', 'ADMIN']}>
              <DepartmentHeadDashboard />
            </ProtectedRoute>
          } />

          <Route path="/payment" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <PaymentPage />
            </ProtectedRoute>
          } />
          <Route path="/pay" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <ChapaPaymentPage />
            </ProtectedRoute>
          } />
          <Route path="/pay/arif" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <ArifPaymentPage />
            </ProtectedRoute>
          } />
          <Route path="/payment-status" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <ChapaPaymentPage />
            </ProtectedRoute>
          } />
          {/* Public */}
          <Route path="/login" element={<Login />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/register" element={<Navigate to="/apply" replace />} />
          <Route path="/student-registration" element={<Navigate to="/apply" replace />} />
          <Route path="/apply" element={<Apply />} />
          <Route path="/change-password" element={
            <ProtectedRoute>
              <ChangePassword />
            </ProtectedRoute>
          } />

          {/* Auto-redirect by role */}
          <Route path="/" element={<RoleRedirect />} />
          

          {/* Student portal */}
          <Route path="/dashboard" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentDashboard />
            </ProtectedRoute>
          } />
          <Route path="/registration" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentRegistration />
            </ProtectedRoute>
          } />
          <Route path="/student/profile" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentProfile />
            </ProtectedRoute>
          } />
          <Route path="/student/transcript" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentTranscript />
            </ProtectedRoute>
          } />
          <Route path="/student/notifications" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentNotifications />
            </ProtectedRoute>
          } />
          <Route path="/student/warnings" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentWarnings />
            </ProtectedRoute>
          } />
          <Route path="/student/exit-exam" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentExitExam />
            </ProtectedRoute>
          } />

          <Route path="/student/deficiencies" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentDeficiencies />
            </ProtectedRoute>
          } />
          <Route path="/student/transfers" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentTransfers />
            </ProtectedRoute>
          } />
          <Route path="/student/withdrawals" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentWithdrawals />
            </ProtectedRoute>
          } />
          <Route path="/student/readmission" element={
            <ProtectedRoute allowedRoles={['STUDENT']}>
              <StudentReadmission />
            </ProtectedRoute>
          } />

          {/* Instructor portal */}
          <Route path="/instructor" element={
            <ProtectedRoute allowedRoles={['INSTRUCTOR']}>
              <InstructorDashboard />
            </ProtectedRoute>
          } />

          {/* Admin portal */}
          <Route path="/admin" element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AdminDashboard />
            </ProtectedRoute>
          } />
          <Route path="/admin/registrar-access" element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <RegistrarAccessSettings />
            </ProtectedRoute>
          } />
          <Route path="/admin/reports" element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <ReportsPage />
            </ProtectedRoute>
          } />

          {/* Registrar portal */}
          <Route path="/registrar" element={
            <ProtectedRoute allowedRoles={['REGISTRAR']}>
              <RegistrarDashboard />
            </ProtectedRoute>
          } />
          <Route path="/registrar/approvals" element={
            <ProtectedRoute allowedRoles={['REGISTRAR']}>
              <RegistrarApproval />
            </ProtectedRoute>
          } />
          <Route path="/registrar/admissions" element={
            <ProtectedRoute allowedRoles={['REGISTRAR']}>
              <RegistrarAdmissions />
            </ProtectedRoute>
          } />
          <Route path="/registrar/payments" element={
            <ProtectedRoute allowedRoles={['REGISTRAR']}>
              <RegistrarPayments />
            </ProtectedRoute>
          } />
          <Route path="/registrar/students" element={
            <ProtectedRoute allowedRoles={['REGISTRAR']}>
              <RegistrarStudents />
            </ProtectedRoute>
          } />
          <Route path="/registrar/warnings" element={
            <ProtectedRoute allowedRoles={['REGISTRAR']}>
              <RegistrarWarnings />
            </ProtectedRoute>
          } />
          <Route path="/registrar/exit-exams" element={
            <ProtectedRoute allowedRoles={['REGISTRAR']}>
              <RegistrarExitExams />
            </ProtectedRoute>
          } />
          <Route path="/registrar/reports" element={
            <ProtectedRoute allowedRoles={['REGISTRAR']}>
              <ReportsPage />
            </ProtectedRoute>
          } />
          <Route path="/registrar/setup" element={
            <ProtectedRoute allowedRoles={['REGISTRAR']}>
              <AcademicSetup />
            </ProtectedRoute>
          } />
          <Route path="/registrar/transfers" element={
            <ProtectedRoute allowedRoles={['REGISTRAR', 'ADMIN']}>
              <RegistrarTransfers />
            </ProtectedRoute>
          } />
          <Route path="/registrar/withdrawals" element={
            <ProtectedRoute allowedRoles={['REGISTRAR', 'ADMIN']}>
              <RegistrarWithdrawals />
            </ProtectedRoute>
          } />
          <Route path="/registrar/readmissions" element={
            <ProtectedRoute allowedRoles={['REGISTRAR', 'ADMIN']}>
              <RegistrarReadmissions />
            </ProtectedRoute>
          } />

          {/* Unauthorized */}
          <Route path="/unauthorized" element={
            <div className="min-h-screen flex items-center justify-center">
              <p className="text-gray-500 text-sm">
                You don't have access to this page.
              </p>
            </div>
          } />

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
    </ThemeProvider>
  );
}
