-- The file type of a receipt's original, stored at upload (#78). The upload URL signs this exact
-- type, so the S3 object always has it. The detail page picks the preview (PDF viewer or image)
-- from it instead of probing the file. Receipts uploaded before this migration have none; the
-- frontend treats them as images.

ALTER TABLE receipts
    ADD COLUMN content_type text
        CHECK (content_type IN ('image/jpeg', 'image/png', 'application/pdf'));
