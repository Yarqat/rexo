import { ImageResponse } from "next/og";

export const alt = "Rexo.email: your mail, your server, your control";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** The social sharing card, drawn at build time. */
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 72,
          color: "#0f1626",
          background:
            "radial-gradient(circle at 0% 0%, #bfdcff 0%, transparent 55%), radial-gradient(circle at 100% 0%, #d6e6ff 0%, transparent 55%), radial-gradient(circle at 100% 100%, #ffe3cf 0%, transparent 55%), radial-gradient(circle at 0% 100%, #d3f3e4 0%, transparent 55%), #eef5ff",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18, fontSize: 38, fontWeight: 700 }}>
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: 18,
              background: "#1f5bff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <svg width="40" height="30" viewBox="0 0 40 30">
              <rect width="40" height="30" rx="4" fill="#fff" />
              <path d="m1 2 19 15L39 2" fill="none" stroke="#1f5bff" strokeWidth="4" />
            </svg>
          </div>
          <div style={{ display: "flex" }}>
            Rexo<span style={{ color: "#1a4fe0" }}>.email</span>
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", fontSize: 104, fontWeight: 700, letterSpacing: -5, lineHeight: 1 }}>
          <span>Your mail. Your server.</span>
          <span style={{ color: "#1f5bff" }}>Your control.</span>
        </div>
        <div style={{ display: "flex", fontSize: 32, color: "#5b6577" }}>
          Open-source email, calendar and contacts you host yourself. No fee per user.
        </div>
      </div>
    ),
    size,
  );
}
