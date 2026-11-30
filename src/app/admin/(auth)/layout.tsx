import Image from "next/image";
import Link from "next/link";

/** Sign-in, two-factor, invite and reset pages: one narrow panel, no admin navigation. */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[440px] flex-col px-4 py-10 sm:py-16">
      <Link href="/" className="mb-10 flex items-center gap-3 self-start">
        <Image src="/brand/mark.png" alt="" width={40} height={24} className="h-auto w-10" />
        <span className="leading-tight">
          <span className="block font-heading text-[17px] font-medium text-fg">Coral Fanatics</span>
          <span className="block text-[13px] text-fg-2">Admin</span>
        </span>
      </Link>
      {children}
    </main>
  );
}
