-- AlterTable
ALTER TABLE "Device" ADD COLUMN     "goneAt" TIMESTAMP(3),
ADD COLUMN     "pendingCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pendingNote" TEXT,
ADD COLUMN     "pendingSince" TIMESTAMP(3),
ADD COLUMN     "reportedAt" TIMESTAMP(3),
ADD COLUMN     "screen" JSONB,
ADD COLUMN     "screenAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Edit" (
    "id" UUID NOT NULL,
    "applicationId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "baseVersion" INTEGER NOT NULL,
    "deviceId" TEXT NOT NULL,
    "deviceLabel" TEXT NOT NULL,
    "madeAt" TIMESTAMP(3) NOT NULL,
    "offline" BOOLEAN NOT NULL DEFAULT false,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT NOT NULL,
    "resultVersion" INTEGER,
    "conflictId" TEXT,

    CONSTRAINT "Edit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Conflict" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "heldEditId" UUID NOT NULL,
    "heldValue" TEXT NOT NULL,
    "heldDeviceId" TEXT NOT NULL,
    "heldDeviceLabel" TEXT NOT NULL,
    "heldMadeAt" TIMESTAMP(3) NOT NULL,
    "heldOffline" BOOLEAN NOT NULL,
    "mergedOthers" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "kept" TEXT,
    "keptValue" TEXT,
    "losingValue" TEXT,
    "losingDevice" TEXT,

    CONSTRAINT "Conflict_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Edit_applicationId_field_resultVersion_idx" ON "Edit"("applicationId", "field", "resultVersion");

-- CreateIndex
CREATE INDEX "Conflict_applicationId_status_idx" ON "Conflict"("applicationId", "status");

-- AddForeignKey
ALTER TABLE "Edit" ADD CONSTRAINT "Edit_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conflict" ADD CONSTRAINT "Conflict_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written (Prisma cannot express a partial index): at most one OPEN
-- conflict per field per device. A device that keeps typing in a held field
-- updates its own held value instead of stacking conflicts.
-- Keep it if a later `prisma migrate dev` proposes dropping it.
CREATE UNIQUE INDEX "Conflict_open_field_device_key" ON "Conflict"("applicationId", "field", "heldDeviceId") WHERE "status" = 'open';
