"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";

const GADGET_API_BASE =
  process.env.NEXT_PUBLIC_GADGET_URL || "https://www.agadget.com.ar";

export default function GadgetEmbedWidget() {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    let cancelled = false;
    const scriptId = "agente-gadget-sdk-script";

    const initWidget = () => {
      if (cancelled || !window.AgenteGadget) return;
      window.AgenteGadget.init({
        apiBaseUrl: GADGET_API_BASE,
        appId: "smartcaja",
        title: "Gadget · SmartCaja",
        subtitle: "Copiloto de caja, stock y ventas",
        placeholder: "Pedile a Gadget (ej: 'abrí el POS' o 'resumen de hoy')...",
        getToken: async () => {
          const res = await fetch("/api/gadget-token");
          if (!res.ok) throw new Error("No se pudo obtener token de Gadget");
          return res.text();
        },
        getContext: () => ({
          currentRoute: window.location.pathname,
          pageTitle: document.title,
        }),
        onUiAction: (action) => {
          if (
            (action.type === "navigate" || action.type === "open_menu") &&
            typeof action.route === "string" &&
            action.route.startsWith("/")
          ) {
            router.push(action.route);
            return true;
          }
        },
      });
    };

    if (window.AgenteGadget) {
      initWidget();
    } else if (!document.getElementById(scriptId)) {
      const s = document.createElement("script");
      s.id = scriptId;
      s.src = `${GADGET_API_BASE.replace(/\/+$/, "")}/gadget-embed.js`;
      s.async = true;
      s.onload = initWidget;
      document.body.appendChild(s);
    }

    return () => {
      cancelled = true;
    };
  }, [router]);

  useEffect(() => {
    // Keep pathname dependency reactive for future context hooks
    void pathname;
  }, [pathname]);

  return null;
}
