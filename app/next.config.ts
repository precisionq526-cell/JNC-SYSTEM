import type { NextConfig } from "next";

const port = process.env.KIOSK_PORT || '3100';
const cloud = process.env.VERCEL === '1' || process.env.KIOSK_DEPLOYMENT === 'cloud';
const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_KIOSK_CLOUD: cloud ? '1' : '0' },
  output: process.env.KIOSK_PORTABLE_BUILD === '1' ? 'standalone' : undefined,
  distDir: process.env.KIOSK_BUILD_DIR || '.next',
  serverExternalPackages: ['mupdf'],
  outputFileTracingIncludes: { '/*': ['./node_modules/mupdf/dist/**/*', './node_modules/pdfjs-dist/standard_fonts/**/*'] },
  turbopack: {
    root: process.cwd(),
  },
  experimental: {
    cpus: process.env.KIOSK_BUILD_CPUS === '1' ? 1 : 2,
    serverActions: {
      bodySizeLimit: cloud ? "4mb" : "210mb",
      allowedOrigins: ['127.0.0.1:' + port, 'localhost:' + port, ...(process.env.NEXT_PUBLIC_LAN_IP ? [process.env.NEXT_PUBLIC_LAN_IP + ':' + port] : [])],
    },
  },
  allowedDevOrigins: ["192.168.1.21"],
};

export default nextConfig;
