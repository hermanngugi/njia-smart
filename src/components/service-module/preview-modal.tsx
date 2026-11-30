import { X } from "lucide-react";
import type { ServiceModuleCtx } from "./use-service-module";

export function PreviewModal({ ctx }: { ctx: ServiceModuleCtx }) {
  const { preview, setPreview } = ctx;
  return (
    <>
      {preview && (
        <div
          className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4"
          onClick={() => setPreview(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-card w-full max-w-5xl h-[90vh] rounded-lg flex flex-col overflow-hidden"
          >
            <div className="flex justify-between items-center p-3 border-b">
              <div className="font-semibold text-sm truncate">{preview.title}</div>
              <button onClick={() => setPreview(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <iframe src={preview.url} className="flex-1 w-full" title={preview.title} />
          </div>
        </div>
      )}
    </>
  );
}
