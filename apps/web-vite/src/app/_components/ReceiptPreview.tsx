import { useEffect, useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { apiBlob } from '../_lib/api';

/**
 * Loads a receipt file through the authenticated `/corp/receipts/:id/file` endpoint
 * (never a public URL) and displays an image or embedded PDF preview.
 */
export function ReceiptPreview({
  receiptId,
  mimeType,
  className = '',
}: {
  receiptId: string;
  mimeType?: string;
  className?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [resolvedMime, setResolvedMime] = useState<string>(mimeType ?? 'image/jpeg');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setLoading(true);
    setError(null);

    apiBlob(`/corp/receipts/${receiptId}/file`)
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setResolvedMime(blob.type || mimeType || 'image/jpeg');
        setUrl(objectUrl);
      })
      .catch((e) => {
        if (!active) return;
        setError(e instanceof Error ? e.message : 'Could not load receipt');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [receiptId, mimeType]);

  if (loading) {
    return (
      <div className={`flex min-h-[240px] items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-sm text-slate-500 ${className}`}>
        <Loader2 size={18} className="mr-2 animate-spin text-primary-600" /> Loading receipt…
      </div>
    );
  }

  if (error || !url) {
    return (
      <div className={`flex min-h-[160px] flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 p-4 text-center text-sm text-slate-500 ${className}`}>
        <FileText size={24} className="mb-2 text-slate-400" />
        <span>{error ?? 'Receipt preview unavailable'}</span>
      </div>
    );
  }

  if (resolvedMime === 'application/pdf') {
    return (
      <div className={`space-y-2 ${className}`}>
        <iframe
          src={url}
          title="Receipt PDF"
          className="h-[460px] w-full rounded-xl border border-slate-200 bg-white"
        />
        <div className="text-right">
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="text-xs font-medium text-primary-700 underline hover:text-primary-800"
          >
            Open PDF in new tab
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className={`overflow-hidden rounded-xl border border-slate-200 bg-slate-50 ${className}`}>
      <a href={url} target="_blank" rel="noreferrer" title="Click to view full size">
        <img
          src={url}
          alt="Uploaded receipt"
          className="max-h-[520px] w-full object-contain"
        />
      </a>
    </div>
  );
}
