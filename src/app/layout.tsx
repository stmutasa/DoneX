import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import "./globals.css";

export const metadata: Metadata = {
  title: "DoneX",
  description: "Your AI-enabled personal task companion",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "DoneX",
  },
  icons: {
    icon: "/icons/icon-192.png",
    apple: "/icons/apple-touch-icon.png",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
};

// Sets the theme before the first paint. The status bar's colour is made here
// too (ThemeProvider keeps it up to date): Next would put its own back on every
// move between pages.
const themeScript = `(function(){var d=true;try{var t=localStorage.getItem("donex-theme")||"system";d=t==="dark"||(t==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);}catch(e){}document.documentElement.setAttribute("data-theme",d?"dark":"light");var m=document.createElement("meta");m.name="theme-color";m.content=d?"#0b0e13":"#f7f5f1";document.head.appendChild(m);})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className={`${GeistSans.variable} font-sans`}>
        {children}
      </body>
    </html>
  );
}
