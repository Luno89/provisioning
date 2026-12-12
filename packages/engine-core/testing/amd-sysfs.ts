import type { KfdNode } from '../src/machine-gpus.js';

export const RAPHAEL_CPU: KfdNode = {
  properties: 'cpu_cores_count 8\nsimd_count 0\nmem_banks_count 1\ncaches_count 0\nio_links_count 2\np2p_links_count 0\ncpu_core_id_base 0\nsimd_id_base 0\nmax_waves_per_simd 0\nlds_size_in_kb 0\ngds_size_in_kb 0\nnum_gws 0\nwave_front_size 0\narray_count 0\nsimd_arrays_per_engine 0\ncu_per_simd_array 0\nsimd_per_cu 0\nmax_slots_scratch_cu 0\ngfx_target_version 0\nvendor_id 0\ndevice_id 0\nlocation_id 0\ndomain 0\ndrm_render_minor 0\nhive_id 0\nnum_sdma_engines 0\nnum_sdma_xgmi_engines 0\nnum_sdma_queues_per_engine 0\nnum_cp_queues 0\ncwsr_size 0\nctl_stack_size 0\nmax_engine_clk_ccompute 5763\n',
  banks: ['heap_type 0\nsize_in_bytes 66226569216\nflags 0\nwidth 64\nmem_clk_max 3600\n'],
};

export const R9700: KfdNode = {
  properties: 'cpu_cores_count 0\nsimd_count 128\nmem_banks_count 1\ncaches_count 138\nio_links_count 1\np2p_links_count 1\ncpu_core_id_base 0\nsimd_id_base 2147487744\nmax_waves_per_simd 16\nlds_size_in_kb 64\ngds_size_in_kb 0\nnum_gws 64\nwave_front_size 32\narray_count 8\nsimd_arrays_per_engine 2\ncu_per_simd_array 8\nsimd_per_cu 2\nmax_slots_scratch_cu 32\ngfx_target_version 120001\nvendor_id 4098\ndevice_id 30033\nlocation_id 768\ndomain 0\ndrm_render_minor 128\nhive_id 0\nnum_sdma_engines 2\nnum_sdma_xgmi_engines 0\nnum_sdma_queues_per_engine 6\nnum_cp_queues 4\ncwsr_size 30699520\nctl_stack_size 28672\nmax_engine_clk_fcompute 2350\nlocal_mem_size 0\nfw_version 3430\ncapability 1752408704\ncapability2 0\ndebug_prop 1495\nsdma_fw_version 36502\nunique_id 4789241949777355922\nnum_xcc 1\nmax_engine_clk_ccompute 5763\n',
  banks: ['heap_type 1\nsize_in_bytes 34208743424\nflags 0\nwidth 256\nmem_clk_max 1258\n'],
  ids: { device: '0x7551\n', revision: '0xc0\n' },
  metrics: String.fromCharCode(120, 0, 1, 3),
  device: ['aer', 'aer_dev_correctable', 'aer_dev_fatal', 'aer_dev_nonfatal', 'ari_enabled', 'board_info', 'boot_vga', 'broken_parity_status', 'class', 'compute_reset_mask', 'config', 'consistent_dma_mask_bits', 'consumer:pci:0000:03:00.1', 'current_link_speed', 'current_link_width', 'd3cold_allowed', 'device', 'dma_mask_bits', 'driver', 'driver_override', 'drm', 'enable', 'enforce_isolation', 'firmware_node', 'fw_version', 'gfx_reset_mask', 'gpu_busy_percent', 'gpu_metrics', 'graphics', 'hdcp_srm', 'hwmon', 'i2c-4', 'i2c-5', 'i2c-6', 'i2c-7', 'i2c-8', 'i2c-9', 'iommu', 'iommu_group', 'ip_discovery', 'irq', 'jpeg_reset_mask', 'link', 'local_cpulist', 'local_cpus', 'max_link_speed', 'max_link_width', 'mem_busy_percent', 'mem_info_gtt_total', 'mem_info_gtt_used', 'mem_info_preempt_used', 'mem_info_vis_vram_total', 'mem_info_vis_vram_used', 'mem_info_vram_total', 'mem_info_vram_used', 'mem_info_vram_vendor', 'modalias', 'msi_bus', 'msi_irqs', 'numa_node', 'power', 'power_dpm_force_performance_level', 'power_dpm_state', 'power_state', 'pp_cur_state', 'pp_dpm_dcefclk', 'pp_dpm_fclk', 'pp_dpm_mclk', 'pp_dpm_pcie', 'pp_dpm_sclk', 'pp_dpm_socclk', 'pp_features', 'pp_force_state', 'pp_num_states', 'pp_power_profile_mode', 'psp_vbflash', 'psp_vbflash_status', 'ras', 'remove', 'rescan', 'reset', 'reset_method', 'resource', 'resource0', 'resource0_resize', 'resource0_wc', 'resource2', 'resource2_resize', 'resource2_wc', 'resource4', 'resource5', 'revision', 'rom', 'run_cleaner_shader', 'sdma_reset_mask', 'subsystem', 'subsystem_device', 'subsystem_vendor', 'thermal_throttling_logging', 'uevent', 'unique_id', 'vbios_build', 'vbios_version', 'vcn_busy_percent', 'vcn_reset_mask', 'vendor', 'wakeup'],
};

export const RAPHAEL_IGPU: KfdNode = {
  properties: 'cpu_cores_count 0\nsimd_count 4\nmem_banks_count 1\ncaches_count 6\nio_links_count 1\np2p_links_count 1\ncpu_core_id_base 0\nsimd_id_base 2147487808\nmax_waves_per_simd 16\nlds_size_in_kb 64\ngds_size_in_kb 0\nnum_gws 0\nwave_front_size 32\narray_count 1\nsimd_arrays_per_engine 1\ncu_per_simd_array 2\nsimd_per_cu 2\nmax_slots_scratch_cu 32\ngfx_target_version 100306\nvendor_id 4098\ndevice_id 5710\nlocation_id 31488\ndomain 0\ndrm_render_minor 129\nhive_id 0\nnum_sdma_engines 1\nnum_sdma_xgmi_engines 0\nnum_sdma_queues_per_engine 2\nnum_cp_queues 8\ncwsr_size 700416\nctl_stack_size 4096\nmax_engine_clk_fcompute 2200\nlocal_mem_size 0\nfw_version 28\ncapability 675521152\ncapability2 0\ndebug_prop 1495\nsdma_fw_version 9\nunique_id 0\nnum_xcc 1\nmax_engine_clk_ccompute 5763\n',
  banks: ['heap_type 1\nsize_in_bytes 33113284608\nflags 0\nwidth 128\nmem_clk_max 1800\n'],
  ids: { device: '0x164e\n', revision: '0xc9\n' },
  metrics: String.fromCharCode(120, 0, 2, 1),
  device: ['aer', 'ari_enabled', 'boot_vga', 'broken_parity_status', 'class', 'compute_reset_mask', 'config', 'consistent_dma_mask_bits', 'consumer:pci:0000:7b:00.1', 'current_link_speed', 'current_link_width', 'd3cold_allowed', 'device', 'dma_mask_bits', 'driver', 'driver_override', 'drm', 'enable', 'enforce_isolation', 'firmware_node', 'fw_version', 'gfx_reset_mask', 'gpu_busy_percent', 'gpu_metrics', 'hdcp_srm', 'hwmon', 'i2c-13', 'i2c-14', 'i2c-15', 'i2c-16', 'iommu', 'iommu_group', 'ip_discovery', 'irq', 'jpeg_reset_mask', 'link', 'local_cpulist', 'local_cpus', 'max_link_speed', 'max_link_width', 'mem_info_gtt_total', 'mem_info_gtt_used', 'mem_info_preempt_used', 'mem_info_vis_vram_total', 'mem_info_vis_vram_used', 'mem_info_vram_total', 'mem_info_vram_used', 'modalias', 'msi_bus', 'msi_irqs', 'numa_node', 'power', 'power_dpm_force_performance_level', 'power_dpm_state', 'power_state', 'pp_cur_state', 'pp_dpm_dcefclk', 'pp_dpm_dclk', 'pp_dpm_fclk', 'pp_dpm_mclk', 'pp_dpm_pcie', 'pp_dpm_sclk', 'pp_dpm_socclk', 'pp_dpm_vclk', 'pp_force_state', 'pp_num_states', 'pp_od_clk_voltage', 'remove', 'rescan', 'reset', 'reset_method', 'resource', 'resource0', 'resource0_wc', 'resource2', 'resource2_wc', 'resource4', 'resource5', 'revision', 'run_cleaner_shader', 'sdma_reset_mask', 'subsystem', 'subsystem_device', 'subsystem_vendor', 'thermal_throttling_logging', 'uevent', 'vbios_build', 'vbios_version', 'vcn_busy_percent', 'vcn_reset_mask', 'vendor', 'wakeup'],
};

export const R9700_WITH_RAPHAEL: Record<string, KfdNode> = { 0: RAPHAEL_CPU, 1: R9700, 2: RAPHAEL_IGPU };

export const PLUGIN_SAYS_FOR_EVERY_PRODUCT_SHA256 = '01a14b2ec8d36c202b76c0d3355e761db6861942df73536e8777769ce055d7ac';

export const PLUGIN_SAYS: [string, string][] = [
  ['7551:C0', 'gpu-ai-pro-r9700'],
  ['744C:C8', 'gpu-rx-7900-xtx'],
  ['15BF:C1', 'gpu-780m'],
  ['1681:C8', 'gpu-680m'],
  ['6605:00', 'gpu-radeon-r7-m260-series'],
  ['6663:00', 'gpu-radeon-hd-8500m-series'],
  ['666F:00', 'gpu-radeon-hd-8500m'],
  ['67DF:C5', 'gpu-radeon-rx-470-graphics'],
  ['15DD:C3', 'gpu-vega-3_10'],
  ['6600:00', 'gpu-hd-8600_8700m'],
  ['6601:00', 'gpu-hd-8500m_8700m'],
  ['66A1:02', 'gpu-mi60_mi50'],
  ['1114:C2', 'gpu-860m'],
  ['1114:C3', 'gpu-840m'],
];

export const R9700_WITH_RAPHAEL_LSPCI = [
  'Slot:\t00:00.0\nClass:\tHost bridge [0600]\nVendor:\tAdvanced Micro Devices, Inc. [AMD] [1022]\nDevice:\tRaphael/Granite Ridge Root Complex [14d8]\nSVendor:\tMicro-Star International Co., Ltd. [MSI] [1462]\nSDevice:\tDevice [7e59]\nProgIf:\t00\n',
  'Slot:\t03:00.0\nClass:\tVGA compatible controller [0300]\nVendor:\tAdvanced Micro Devices, Inc. [AMD/ATI] [1002]\nDevice:\tNavi 48 [Radeon AI PRO R9700] [7551]\nSVendor:\tASUSTeK Computer Inc. [1043]\nSDevice:\tDevice [0626]\nRev:\tc0\nProgIf:\t00\nDriver:\tamdgpu\nModule:\tamdgpu\nIOMMUGroup:\t15\n',
  'Slot:\t7b:00.0\nClass:\tVGA compatible controller [0300]\nVendor:\tAdvanced Micro Devices, Inc. [AMD/ATI] [1002]\nDevice:\tRaphael [164e]\nSVendor:\tMicro-Star International Co., Ltd. [MSI] [1462]\nSDevice:\tDevice [7e59]\nRev:\tc9\nProgIf:\t00\nDriver:\tamdgpu\nModule:\tamdgpu\nIOMMUGroup:\t31\n',
].join('\n');
