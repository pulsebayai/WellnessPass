import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = { title: 'Wellness Pass', description: 'Your wellness membership, simplified.' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
