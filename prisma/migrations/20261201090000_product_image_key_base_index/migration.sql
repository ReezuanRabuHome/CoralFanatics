-- The public photo route (/media) looks a photo up by its key base on every request.
-- CreateIndex
CREATE INDEX "ProductImage_r2KeyBase_idx" ON "ProductImage"("r2KeyBase");
