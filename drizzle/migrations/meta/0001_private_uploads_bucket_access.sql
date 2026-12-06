CREATE POLICY "MastiBase server-only uploads access"
ON storage.objects
FOR ALL
TO service_role
USING (bucket_id = 'uploads')
WITH CHECK (bucket_id = 'uploads');