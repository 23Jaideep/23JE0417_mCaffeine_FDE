
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "PEP Brands | PO Approval",
  description: "Purchase Order Approval Tool",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
