import type { Metadata, Viewport } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "התאמת גבייה | עמית אקסלנס",
  description: "התאמה פרטית בין דוח הגבייה של הבניין לתנועות הבנק",
  icons: { icon: { url: "/brand/amit-mark.webp", type: "image/webp" } },
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="he" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
