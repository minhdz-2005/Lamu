import { authContent } from "@/features/auth/content";

/**
 * Logo chính thức của Lamu (icon + chữ "Lamu" + tagline), dùng asset thật trong
 * `public/auth`. Hai biến thể sáng/tối được đổi bằng `[data-theme]` giống
 * AuthHeader/IdentityHeader. Không dùng mark chữ "L" mặc định nữa.
 */
export function BrandLogo() {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        className="brand-logo brand-logoLight"
        src={authContent.logo}
        width={195}
        height={60}
        alt="Lamu"
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        className="brand-logo brand-logoDark"
        src={authContent.darkLogo}
        width={195}
        height={60}
        alt="Lamu"
      />
    </>
  );
}
