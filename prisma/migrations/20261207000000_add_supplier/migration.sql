ALTER TABLE "ShiftRecord" ADD COLUMN "supplier" TEXT;

CREATE INDEX "ShiftRecord_userId_supplier_idx" ON "ShiftRecord"("userId", "supplier");
