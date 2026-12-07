// Netlify Function — Tahap 1 Health & Konfigurasi Aman
// Tidak menggunakan Express persisten; berjalan stateless di Netlify Functions.

interface NetlifyEvent {
  httpMethod: string;
  path: string;
}

export const handler = async (event: NetlifyEvent) => {
  if (event.httpMethod !== 'GET') {
    return {
      statusCode: 405,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: 'Metode tidak diizinkan' }),
    };
  }

  const supabaseConfigured = Boolean(
    process.env.VITE_SUPABASE_URL && process.env.VITE_SUPABASE_ANON_KEY
  );

  return {
    statusCode: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
    body: JSON.stringify({
      app: 'EMURA APP',
      stage: 'Tahap 1 — Fondasi & Preview Aman',
      mode: supabaseConfigured ? 'SUPABASE_READY' : 'MODE_DEMO',
      timezone: 'Asia/Jakarta',
      timestamp: new Date().toISOString(),
    }),
  };
};
