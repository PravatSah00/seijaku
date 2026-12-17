import type { Metadata } from "next";
import localFont from "next/font/local";
import Script from "next/script";
import AppShell from "@/src/components/AppShell";
import { CustomerAuthProvider } from "@/src/lib/customer-auth";
import { ShopStateProvider } from "@/src/components/shop/ShopStateProvider";
import "./globals.css";

const inter = localFont({
  variable: "--font-inter",
  src: [
    {
      path: "./fonts/inter-latin-300-normal.woff2",
      weight: "300",
      style: "normal",
    },
    {
      path: "./fonts/inter-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
    {
      path: "./fonts/inter-latin-500-normal.woff2",
      weight: "500",
      style: "normal",
    },
  ],
});

const playfair = localFont({
  variable: "--font-playfair",
  src: [
    {
      path: "./fonts/playfair-display-latin-400-normal.woff2",
      weight: "400",
      style: "normal",
    },
  ],
});

export const metadata: Metadata = {
  title: "Seijaku",
  description: "Quiet commerce for fragrance, objects, textiles, and guided ritual.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body suppressHydrationWarning className={`${inter.variable} ${playfair.variable} antialiased`}>
        <Script id="meta-pixel" strategy="afterInteractive">
          {`
            !function(f,b,e,v,n,t,s)
            {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
            n.callMethod.apply(n,arguments):n.queue.push(arguments)};
            if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
            n.queue=[];t=b.createElement(e);t.async=!0;
            t.src=v;s=b.getElementsByTagName(e)[0];
            s.parentNode.insertBefore(t,s)}(window, document,'script',
            'https://connect.facebook.net/en_US/fbevents.js');
            fbq('init', '780788861505825');
            fbq('track', 'PageView');
          `}
        </Script>
        <noscript>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            height={1}
            width={1}
            style={{ display: "none" }}
            src="https://www.facebook.com/tr?id=780788861505825&ev=PageView&noscript=1"
            alt=""
          />
        </noscript>
        <CustomerAuthProvider>
          <ShopStateProvider>
            <AppShell>{children}</AppShell>
          </ShopStateProvider>
        </CustomerAuthProvider>
      </body>
    </html>
  );
}

