/**
 * ReceiptFilePicker – file selection and validation for receipt photos.
 *
 * Controlled: the parent owns the selected file and does the upload.
 * See docs/features/01-upload-processing.md.
 */
import { useId } from 'react';
import { ContentType } from '@/api';
import { Button } from '@/components/ui/button';
import { formatBytes, RECEIPT_IMAGE_TYPES } from '@/features/receipts/receiptImage';

interface ReceiptFilePickerProps {
  file: File | null;
  onChange: (file: File | null) => void;
  disabled?: boolean;
  error?: string;
  validating?: boolean;
}

export function ReceiptFilePicker({
  file: selectedFile,
  onChange,
  disabled = false,
  error,
  validating = false
}: ReceiptFilePickerProps) {
  function handleChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) onChange(file);
  }

  const inputId = useId();

  return (
    <div className="flex flex-col gap-2">
      {/* Hidden native file input */}
      <input
        id={inputId}
        type="file"
        accept={[...RECEIPT_IMAGE_TYPES, ContentType.ApplicationPdf, '.pdf'].join(',')}
        disabled={disabled}
        className="peer sr-only"
        aria-label="Kassenzettel-Datei auswählen"
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${inputId}-error` : undefined}
        onChange={handleChange}
      />

      {selectedFile ? (
        /* Selected state */
        <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted px-3 py-2 text-sm">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-1 text-foreground">
            <span className="truncate" title={selectedFile.name}>
              {selectedFile.name}
            </span>{' '}
            <span className="shrink-0 text-muted-foreground">
              ({formatBytes(selectedFile.size)})
            </span>
          </span>
          <Button
            type="button"
            size="icon"
            variant="outline"
            onClick={() => onChange(null)}
            disabled={disabled}
            aria-label="Ausgewählte Datei entfernen"
          >
            <span aria-hidden="true">✕</span>
          </Button>
        </div>
      ) : (
        /* Empty state – click-to-browse trigger */
        <label
          htmlFor={inputId}
          className="flex cursor-pointer flex-col items-center justify-center rounded-md border-2 border-dashed border-input px-4 py-6 text-center text-sm text-muted-foreground hover:border-foreground hover:text-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-disabled:cursor-not-allowed peer-disabled:opacity-50"
        >
          <span className="text-2xl" aria-hidden="true">
            📄
          </span>
          <span className="mt-1">JPG, PNG oder einseitiges PDF auswählen</span>
          <span className="text-xs text-muted-foreground">Maximal 5 MB</span>
        </label>
      )}

      {/* Replace link – only shown when a file is selected */}
      {selectedFile && !disabled && (
        <label
          htmlFor={inputId}
          className="w-fit cursor-pointer rounded-md text-xs text-muted-foreground underline hover:text-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring"
        >
          Andere Datei auswählen
        </label>
      )}

      <div role="status" className="text-sm text-gray-600">
        {validating && 'Das PDF wird geprüft…'}
      </div>
      {error && (
        <p id={`${inputId}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
