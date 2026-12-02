-- CreateTable
CREATE TABLE "OrderMoveDone" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "move" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderMoveDone_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OrderMoveDone_orderId_move_key" ON "OrderMoveDone"("orderId", "move");

-- AddForeignKey
ALTER TABLE "OrderMoveDone" ADD CONSTRAINT "OrderMoveDone_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
