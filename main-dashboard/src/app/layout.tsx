import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import Shell from "@/components/Shell";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"], weight: ["400", "500", "600"] });

export const metadata: Metadata = {
  title: "Sleep monitor",
  description: "Smart Sleep Cycle & Wake-up Assistant — live sleep monitor",
};

export const viewport: Viewport = { themeColor: "#14130f", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} antialiased`}>
      <body className="min-h-screen bg-[#14130f] text-[#f1ebdf]">
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
