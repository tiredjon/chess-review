import { DocumentTitle } from "@/components/document-title";
import { TamerlaneScreen } from "@/components/tamerlane/tamerlane-screen";

// Шахматы Тамерлана: доска 11×10 с цитаделями, бот трёх уровней или игра вдвоём.
export default function TamerlanePage() {
  return (
    <main className="mx-auto flex w-full max-w-[1320px] flex-1 flex-col px-3 py-3 sm:px-5 sm:py-4">
      <DocumentTitle page="tamerlane" />
      <TamerlaneScreen />
    </main>
  );
}
