import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-3 px-6 py-20 text-center">
      <p className="text-5xl font-extrabold">404</p>
      <p className="text-soft">Страница не найдена · Page not found</p>
      <Link href="/" className="font-bold text-green hover:underline">
        ← Chess Review
      </Link>
    </main>
  );
}
