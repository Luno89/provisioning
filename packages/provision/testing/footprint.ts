const MB = 1024 ** 2;

export const MEASURED_PEAK = 1_363_702_193;

export const RUN_NEEDS = Math.ceil((MEASURED_PEAK * 1.5) / MB) * MB;

const GB = 1024 ** 3;

export const CLUSTER_RUN_MEASURED = 31_680 * MB;

export const CLUSTER_RUN_NEEDS = Math.ceil(CLUSTER_RUN_MEASURED / GB) * GB;

export const IMAGE_BUILD_MEASURED = 4400 * MB;

export const IMAGE_BUILD_NEEDS = Math.ceil((IMAGE_BUILD_MEASURED * 1.25) / GB) * GB;

export const VM_RUN_MEASURED = 96 * GB;

export const VM_RUN_NEEDS = Math.ceil((VM_RUN_MEASURED * 1.25) / GB) * GB;
