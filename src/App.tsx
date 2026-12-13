import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { AuthProvider, useAuth } from './context/AuthContext';
import { EmuraDataProvider } from './context/EmuraDataContext';
import { AkuntansiPage } from './pages/AkuntansiPage';
import { DashboardPage } from './pages/DashboardPage';
import { KekuranganKasirPage } from './pages/KekuranganKasirPage';
import { LaporanPage } from './pages/LaporanPage';
import { LoginPage } from './pages/LoginPage';
import { MasterPage } from './pages/MasterPage';
import { MutasiStokPage } from './pages/MutasiStokPage';
import { PelangganPage } from './pages/PelangganPage';
import { PembelianPage } from './pages/PembelianPage';
import { PengaturanPage } from './pages/PengaturanPage';
import { PenjualanPage } from './pages/PenjualanPage';
import { PosPage } from './pages/PosPage';
import { RekapHarianPage } from './pages/RekapHarianPage';
import { SaldoDigitalPage } from './pages/SaldoDigitalPage';
import { StokOpnamePage } from './pages/StokOpnamePage';

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <AppShell>{children}</AppShell>;
}

function AppRoutes() {
  const { user } = useAuth();

  return (
    <Routes>
      <Route
        path="/login"
        element={user ? <Navigate to="/dashboard" replace /> : <LoginPage />}
      />
      <Route
        path="/dashboard"
        element={
          <ProtectedRoute>
            <DashboardPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/pos"
        element={
          <ProtectedRoute>
            <PosPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/penjualan"
        element={
          <ProtectedRoute>
            <PenjualanPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/pembelian"
        element={
          <ProtectedRoute>
            <PembelianPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/mutasi"
        element={
          <ProtectedRoute>
            <MutasiStokPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/stok-opname"
        element={
          <ProtectedRoute>
            <StokOpnamePage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/saldo-digital"
        element={
          <ProtectedRoute>
            <SaldoDigitalPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/master"
        element={
          <ProtectedRoute>
            <MasterPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/akuntansi"
        element={
          <ProtectedRoute>
            <AkuntansiPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/laporan"
        element={
          <ProtectedRoute>
            <LaporanPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/rekap-harian"
        element={
          <ProtectedRoute>
            <RekapHarianPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/kekurangan-kasir"
        element={
          <ProtectedRoute>
            <KekuranganKasirPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/pelanggan"
        element={
          <ProtectedRoute>
            <PelangganPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/pengaturan"
        element={
          <ProtectedRoute>
            <PengaturanPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/akses"
        element={
          <ProtectedRoute>
            <PengaturanPage initialTab="akses" />
          </ProtectedRoute>
        }
      />
      <Route
        path="*"
        element={<Navigate to={user ? '/dashboard' : '/login'} replace />}
      />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <EmuraDataProvider>
          <AppRoutes />
        </EmuraDataProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
