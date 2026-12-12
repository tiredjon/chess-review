import { DocumentTitle } from "@/components/document-title";
import { TamerlaneLearn } from "@/components/tamerlane/tamerlane-learn";

// Обучение шахматам Тамерлана: уроки на доске с заданиями.
export default function TamerlaneLearnPage() {
  return (
    <main className="mx-auto flex w-full max-w-[1320px] flex-1 flex-col px-3 py-3 sm:px-5 sm:py-4">
      <DocumentTitle page="tamerlaneLearn" />
      <TamerlaneLearn />
    </main>
  );
}
