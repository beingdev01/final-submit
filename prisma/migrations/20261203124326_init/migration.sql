-- CreateTable
CREATE TABLE "ServerBoot" (
    "id" SERIAL NOT NULL,
    "sha" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServerBoot_pkey" PRIMARY KEY ("id")
);
