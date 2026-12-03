-- AlterTable
ALTER TABLE "Sandbox" ADD COLUMN     "pairLockedUntil" TIMESTAMP(3),
ADD COLUMN     "pairWrongTries" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Handoff" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "cafeTokenHash" TEXT NOT NULL,
    "cafeName" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'print',
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "endReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "codeExpiresAt" TIMESTAMP(3) NOT NULL,
    "sandboxId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "expiresAt" TIMESTAMP(3),
    "viewedAt" TIMESTAMP(3),
    "printFetchedAt" TIMESTAMP(3),
    "printedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "Handoff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PhotoDraft" (
    "applicationId" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "crop" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedByDeviceId" TEXT,

    CONSTRAINT "PhotoDraft_pkey" PRIMARY KEY ("applicationId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Handoff_cafeTokenHash_key" ON "Handoff"("cafeTokenHash");

-- CreateIndex
CREATE INDEX "Handoff_codeHash_idx" ON "Handoff"("codeHash");

-- CreateIndex
CREATE INDEX "Handoff_sandboxId_idx" ON "Handoff"("sandboxId");

-- CreateIndex
CREATE INDEX "Handoff_createdAt_idx" ON "Handoff"("createdAt");

-- AddForeignKey
ALTER TABLE "Handoff" ADD CONSTRAINT "Handoff_sandboxId_fkey" FOREIGN KEY ("sandboxId") REFERENCES "Sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoDraft" ADD CONSTRAINT "PhotoDraft_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written (Prisma 6 cannot express partial indexes): at most one WAITING
-- handoff per pairing code, so a code typed on a phone can never match two
-- café screens. Prisma's next `migrate dev` will propose dropping this index;
-- delete that line from the generated migration.
CREATE UNIQUE INDEX "Handoff_waiting_code_key" ON "Handoff"("codeHash") WHERE "status" = 'waiting';
