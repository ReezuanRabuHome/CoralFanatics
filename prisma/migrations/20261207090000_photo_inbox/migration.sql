-- AlterTable
ALTER TABLE "PendingUpload" ADD COLUMN     "fileName" TEXT,
ADD COLUMN     "inboxBatchId" TEXT,
ADD COLUMN     "inboxHash" TEXT;

-- CreateTable
CREATE TABLE "InboxBatch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "fileCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InboxBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InboxBatch_createdAt_idx" ON "InboxBatch"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PendingUpload_inboxHash_key" ON "PendingUpload"("inboxHash");

-- CreateIndex
CREATE INDEX "PendingUpload_inboxBatchId_status_idx" ON "PendingUpload"("inboxBatchId", "status");

-- AddForeignKey
ALTER TABLE "PendingUpload" ADD CONSTRAINT "PendingUpload_inboxBatchId_fkey" FOREIGN KEY ("inboxBatchId") REFERENCES "InboxBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

