/**
 * The machine each package build's container runs on
 * (builder-instance.ts): what every graph measured builds in, with room
 * (findings: package-builds-container-test). This file is part of the
 * builder's version (`BUILDER_VERSION`, hashed with the image by
 * deploy-platform), as a build's answer depends on the machine too: a
 * "too large to build" from a smaller one never stands once it grows.
 */
export const builderMachine = { vcpu: 1, memoryMib: 2048, diskMb: 4000 };
