// Root document layout for the NexDesk PWA. Defines global metadata, viewport settings,
// the shared navigation shell, and inline scripts for theme restoration and service worker registration.

import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Navigation } from "@/components/navigation";


// PWA metadata that links the manifest and icons and configures standalone iOS behavior.
export const metadata: Metadata = {
  title: "NexDesk - Factory Shift Records",
  description: "Mobile-first production record-management PWA for factory shift supervisors.",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "NexDesk",
  },
  icons: {
    icon: "/icons/icon-192.png",
    apple: "/icons/icon-192.png",
  },
};

// Locks the mobile viewport scale and tints the browser chrome to match the app shell.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#09090b",
};

// Wraps every page with the persistent navigation and shared document shell.
// Inputs: children React nodes for the active route. Returns the root HTML document.
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Inline scripts run before hydration: the theme script prevents a light-mode flash,
  // and the service worker script registers only in secure contexts after page load.
  return (
    <html lang="en">
      <head>
        <link rel="apple-touch-icon" href="/icons/icon-192.png" />
        <script dangerouslySetInnerHTML={{ __html: "try { if (localStorage.getItem('nexdesk-theme') === 'dark') document.documentElement.classList.add('theme-dark'); } catch {}" }} />
      </head>
      <body className="min-h-screen bg-[#e4eae6] text-[#131416] antialiased selection:bg-[#1b6c80] selection:text-white flex flex-col">
        <Navigation />
        <main className="flex-1 pb-20 md:pb-8">{children}</main>

        {/* Service Worker Registration */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost')) {
                window.addEventListener('load', function() {
                  navigator.serviceWorker.register('/sw.js').catch(function(err) {
                    console.log('SW registration failed:', err);
                  });
                });
              }
            `,
          }}
        />
      </body>
    </html>
  );
}
