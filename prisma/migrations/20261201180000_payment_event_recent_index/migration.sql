-- CreateIndex
CREATE INDEX "PaymentEvent_signatureValid_receivedAt_idx" ON "PaymentEvent"("signatureValid", "receivedAt");

