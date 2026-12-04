import { Upload } from 'lucide-react';
import { ReceiptFilePicker } from '@/components/ReceiptFilePicker';
import { ReceiptProcessingNotice } from '@/components/ReceiptProcessingNotice';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatBytes } from '@/features/receipts/receiptImage';
import type { useReceiptUpload } from '@/features/receipts/useReceiptUpload';

export function ReceiptUploadSection({
  householdId,
  disabled,
  workflow
}: {
  householdId: string;
  disabled: boolean;
  workflow: ReturnType<typeof useReceiptUpload>;
}) {
  const {
    file,
    fileError,
    validatingPdf,
    preparing,
    upload,
    trackedUploads,
    handleUpload,
    handleFileChange
  } = workflow;

  return (
    <section aria-labelledby="upload-heading">
      <Card>
        <CardHeader>
          <CardTitle id="upload-heading">Kassenzettel hochladen</CardTitle>
        </CardHeader>
        <CardContent>
          <ReceiptFilePicker
            file={file}
            onChange={(next) => void handleFileChange(next)}
            disabled={disabled}
            error={fileError}
            validating={validatingPdf}
          />

          {file && (
            <Button
              type="button"
              onClick={handleUpload}
              disabled={disabled || validatingPdf || Boolean(fileError)}
              className="mt-3 w-full sm:w-auto"
            >
              <Upload className="size-4 shrink-0" aria-hidden="true" />
              {upload.isPending ? 'Upload läuft…' : 'Hochladen'}
            </Button>
          )}

          {upload.isPending && (
            <p role="status" className="mt-2 text-sm text-gray-600">
              {upload.isPaused
                ? 'Der Upload wartet auf eine Verbindung.'
                : preparing
                  ? 'Das Bild wird vorbereitet…'
                  : 'Der Kassenzettel wird hochgeladen…'}
            </p>
          )}

          {upload.isSuccess && (
            <p role="status" className="mt-2 text-sm text-green-700">
              Kassenzettel erfolgreich hochgeladen.
              {upload.data.uploadedSize < upload.data.originalSize && (
                <span className="block">
                  Bildgrösse von {formatBytes(upload.data.originalSize)} auf{' '}
                  {formatBytes(upload.data.uploadedSize)} reduziert.
                </span>
              )}
            </p>
          )}

          {upload.isError && (
            <p role="alert" className="mt-2 text-sm text-red-600">
              {upload.error.message}
            </p>
          )}
          {trackedUploads.map(({ id, uploadedAt }) => (
            <ReceiptProcessingNotice
              key={id}
              householdId={householdId}
              receiptId={id}
              uploadedAt={uploadedAt}
            />
          ))}
        </CardContent>
      </Card>
    </section>
  );
}
