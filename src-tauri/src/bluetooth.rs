use crate::logger;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::mem::size_of;
use std::sync::RwLock;
use windows::core::{GUID, PCWSTR, PWSTR};
use windows::Win32::Devices::Bluetooth::{
    BluetoothFindDeviceClose, BluetoothFindFirstDevice, BluetoothFindFirstRadio,
    BluetoothFindNextDevice, BluetoothFindNextRadio, BluetoothFindRadioClose,
    BLUETOOTH_DEVICE_INFO, BLUETOOTH_DEVICE_SEARCH_PARAMS, BLUETOOTH_FIND_RADIO_PARAMS,
};
use windows::Win32::Devices::DeviceAndDriverInstallation::{
    SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiEnumDeviceInterfaces,
    SetupDiGetClassDevsW, SetupDiGetDeviceInstanceIdW, SetupDiGetDeviceInterfaceDetailW,
    SetupDiGetDevicePropertyW, DIGCF_ALLCLASSES, DIGCF_DEVICEINTERFACE, DIGCF_PRESENT,
    SP_DEVICE_INTERFACE_DATA, SP_DEVICE_INTERFACE_DETAIL_DATA_W, SP_DEVINFO_DATA,
};
use windows::Win32::Devices::Properties::{DEVPROPKEY, DEVPROPTYPE};
use windows::Win32::Foundation::{CloseHandle, HANDLE, RPC_E_CHANGED_MODE};
use windows::Win32::Media::Audio::{
    eAll, IDeviceTopology, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE,
};
use windows::Win32::Media::KernelStreaming::{IKsControl, KSIDENTIFIER};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
    FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::IO::DeviceIoControl;

const IOCTL_BTH_DISCONNECT_DEVICE: u32 = 0x0041_000C;
const IOCTL_KS_PROPERTY: u32 = 0x002F_0003;
const DEVICE_STATEMASK_ALL: DEVICE_STATE = DEVICE_STATE(0x0000_000F);
const KSPROPSETID_BTAUDIO: GUID = GUID::from_u128(0x7FA06C40_B8F6_4C7E_8556_E8C33A12E54D);
const KSCATEGORY_TOPOLOGY: GUID = GUID::from_u128(0xDDA54A40_1E4C_11D1_A050_405705C10000);
const KSCATEGORY_AUDIO: GUID = GUID::from_u128(0x6994AD04_93EF_11D0_A3CC_00A0C9223196);
const KSPROPERTY_ONESHOT_RECONNECT: u32 = 0;
const KSPROPERTY_ONESHOT_DISCONNECT: u32 = 1;
const KSPROPERTY_TYPE_GET: u32 = 1;

// DEVPKEY_Bluetooth_Battery: {104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2
const DEVPKEY_BLUETOOTH_BATTERY: DEVPROPKEY = DEVPROPKEY {
    fmtid: GUID::from_u128(0x104EA319_6EE2_4701_BD47_8DDBF425BBE5),
    pid: 2,
};

// DEVPKEY_Device_ContainerId: {8C7ED206-3F8A-4827-B3AB-AE9E1FAEFC6C} 2
const DEVPKEY_DEVICE_CONTAINERID: DEVPROPKEY = DEVPROPKEY {
    fmtid: GUID::from_u128(0x8C7ED206_3F8A_4827_B3AB_AE9E1FAEFC6C),
    pid: 2,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BluetoothDeviceEntry {
    pub address: String,
    pub address_u64: u64,
    pub name: String,
    pub connected: bool,
    pub is_audio: bool,
    pub category: String, // "headset" | "audio" | "peripheral" | "phone" | "other"
    pub battery: Option<u8>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BluetoothToggleResult {
    pub ok: bool,
    pub connected: bool,
    pub message: String,
    pub opened_settings_fallback: bool,
}

#[derive(Default)]
pub struct BluetoothState(pub RwLock<Vec<BluetoothDeviceEntry>>);

pub fn format_mac(addr: u64) -> String {
    let bytes = addr.to_be_bytes();
    format!(
        "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
        bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7]
    )
}

pub fn format_mac_compact(addr: u64) -> String {
    format!("{:012X}", addr & 0x0000_FFFF_FFFF_FFFF)
}

pub fn classify_cod(cod: u32) -> (&'static str, bool) {
    let major = (cod >> 8) & 0x1F;
    let minor = (cod >> 2) & 0x3F;
    match major {
        0x04 => {
            if matches!(minor, 0x01 | 0x02 | 0x06 | 0x08 | 0x09) {
                ("headset", true)
            } else {
                ("audio", true)
            }
        }
        0x05 => ("peripheral", false),
        0x02 => ("phone", false),
        _ => ("other", false),
    }
}

pub fn sort_devices(devices: &mut [BluetoothDeviceEntry]) {
    devices.sort_by(|a, b| {
        let rank = |d: &BluetoothDeviceEntry| -> u8 {
            match (d.connected, d.is_audio, d.category == "headset") {
                (true, true, true) => 0,
                (true, true, false) => 1,
                (false, true, true) => 2,
                (false, true, false) => 3,
                (true, false, _) => 4,
                (false, false, _) => 5,
            }
        };
        rank(a)
            .cmp(&rank(b))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

fn read_utf16_nul(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len]).trim().to_string()
}

fn collect_battery_map() -> HashMap<String, u8> {
    let mut map = HashMap::new();
    unsafe {
        let Ok(dev_info) = SetupDiGetClassDevsW(
            None,
            None,
            None,
            DIGCF_PRESENT | DIGCF_ALLCLASSES,
        ) else {
            return map;
        };

        let mut index = 0u32;
        loop {
            let mut info_data = SP_DEVINFO_DATA {
                cbSize: size_of::<SP_DEVINFO_DATA>() as u32,
                ..Default::default()
            };
            if SetupDiEnumDeviceInfo(dev_info, index, &mut info_data).is_err() {
                break;
            }
            index += 1;

            let mut id_buf = [0u16; 512];
            if SetupDiGetDeviceInstanceIdW(dev_info, &info_data, Some(&mut id_buf), None).is_err() {
                continue;
            }
            let inst_id = read_utf16_nul(&id_buf).to_ascii_uppercase();
            if !(inst_id.starts_with("BTH") && inst_id.contains("DEV_")) {
                continue;
            }

            let mut prop_type = DEVPROPTYPE::default();
            let mut prop_buf = [0u8; 4];
            let mut required = 0u32;
            if SetupDiGetDevicePropertyW(
                dev_info,
                &info_data,
                &DEVPKEY_BLUETOOTH_BATTERY,
                &mut prop_type,
                Some(&mut prop_buf),
                Some(&mut required),
                0,
            )
            .is_ok()
                && required >= 1
            {
                let pct = prop_buf[0];
                if pct <= 100 {
                    if let Some(pos) = inst_id.find("DEV_") {
                        let rest = &inst_id[pos + 4..];
                        if rest.len() >= 12
                            && rest[..12].bytes().all(|b| b.is_ascii_hexdigit())
                        {
                            map.insert(rest[..12].to_string(), pct);
                        }
                    }
                }
            }
        }

        let _ = SetupDiDestroyDeviceInfoList(dev_info);
    }
    map
}

pub fn list_paired_devices() -> Vec<BluetoothDeviceEntry> {
    let batteries = collect_battery_map();
    let mut devices = Vec::new();

    unsafe {
        let params = BLUETOOTH_DEVICE_SEARCH_PARAMS {
            dwSize: size_of::<BLUETOOTH_DEVICE_SEARCH_PARAMS>() as u32,
            fReturnAuthenticated: true.into(),
            fReturnRemembered: true.into(),
            fReturnUnknown: false.into(),
            fReturnConnected: true.into(),
            fIssueInquiry: false.into(), // zero radio scan, fast cached query
            cTimeoutMultiplier: 0,
            hRadio: HANDLE::default(),
        };

        let mut info = BLUETOOTH_DEVICE_INFO {
            dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
            ..Default::default()
        };

        let Ok(hfind) = BluetoothFindFirstDevice(&params, &mut info) else {
            return devices;
        };

        loop {
            let name = read_utf16_nul(&info.szName);
            let addr_u64 = info.Address.Anonymous.ullLong & 0x0000_FFFF_FFFF_FFFF;
            if addr_u64 != 0 && !name.is_empty() {
                let (category, is_audio) = classify_cod(info.ulClassofDevice);
                let compact = format_mac_compact(addr_u64);
                let battery = batteries.get(&compact).copied();
                devices.push(BluetoothDeviceEntry {
                    address: format_mac(addr_u64),
                    address_u64: addr_u64,
                    name,
                    connected: info.fConnected.as_bool(),
                    is_audio,
                    category: category.to_string(),
                    battery,
                });
            }

            info = BLUETOOTH_DEVICE_INFO {
                dwSize: size_of::<BLUETOOTH_DEVICE_INFO>() as u32,
                ..Default::default()
            };
            if BluetoothFindNextDevice(hfind, &mut info).is_err() {
                break;
            }
        }

        let _ = BluetoothFindDeviceClose(hfind);
    }

    sort_devices(&mut devices);
    devices
}

unsafe fn pwstr_to_string_free(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    let s = p.to_string().unwrap_or_default();
    CoTaskMemFree(Some(p.0 as *const _));
    s
}

unsafe fn read_dev_container_id(
    dev_info: windows::Win32::Devices::DeviceAndDriverInstallation::HDEVINFO,
    info_data: &SP_DEVINFO_DATA,
) -> Option<[u8; 16]> {
    let mut prop_type = DEVPROPTYPE::default();
    let mut prop_buf = [0u8; 16];
    let mut required = 0u32;
    if SetupDiGetDevicePropertyW(
        dev_info,
        info_data,
        &DEVPKEY_DEVICE_CONTAINERID,
        &mut prop_type,
        Some(&mut prop_buf),
        Some(&mut required),
        0,
    )
    .is_ok()
        && required == 16
    {
        Some(prop_buf)
    } else {
        None
    }
}

fn collect_device_container_and_endpoints(
    mac_compact: &str,
) -> (HashSet<[u8; 16]>, HashSet<String>) {
    let mut containers = HashSet::<[u8; 16]>::new();
    let mut mmdev_list = Vec::<([u8; 16], String)>::new();

    unsafe {
        let Ok(dev_info) = SetupDiGetClassDevsW(None, None, None, DIGCF_ALLCLASSES) else {
            return (containers, HashSet::new());
        };

        let mut index = 0u32;
        loop {
            let mut info_data = SP_DEVINFO_DATA {
                cbSize: size_of::<SP_DEVINFO_DATA>() as u32,
                ..Default::default()
            };
            if SetupDiEnumDeviceInfo(dev_info, index, &mut info_data).is_err() {
                break;
            }
            index += 1;

            let mut id_buf = [0u16; 512];
            if SetupDiGetDeviceInstanceIdW(dev_info, &info_data, Some(&mut id_buf), None).is_err() {
                continue;
            }
            let inst_id = read_utf16_nul(&id_buf).to_ascii_uppercase();

            if inst_id.starts_with("BTH") && inst_id.contains(mac_compact) {
                if let Some(cid) = read_dev_container_id(dev_info, &info_data) {
                    containers.insert(cid);
                }
            } else if inst_id.starts_with("SWD\\MMDEVAPI\\") {
                if let Some(cid) = read_dev_container_id(dev_info, &info_data) {
                    let suffix = inst_id["SWD\\MMDEVAPI\\".len()..].to_string();
                    mmdev_list.push((cid, suffix));
                }
            }
        }

        let _ = SetupDiDestroyDeviceInfoList(dev_info);
    }

    let endpoint_ids = mmdev_list
        .into_iter()
        .filter(|(cid, _)| containers.contains(cid))
        .map(|(_, ep)| ep)
        .collect();

    (containers, endpoint_ids)
}

unsafe fn invoke_bt_audio_oneshot(
    mac_compact: &str,
    endpoint_hints: &HashSet<String>,
    connect: bool,
) -> (usize, usize) {
    let mut matched = 0usize;
    let mut succeeded = 0usize;

    let Ok(enumerator): windows::core::Result<IMMDeviceEnumerator> =
        CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)
    else {
        return (0, 0);
    };

    // Include DEVICE_STATE_NOTPRESENT so disconnected Win11 Bluetooth endpoints are found
    let Ok(collection) = enumerator.EnumAudioEndpoints(eAll, DEVICE_STATEMASK_ALL) else {
        return (0, 0);
    };

    let Ok(count) = collection.GetCount() else {
        return (0, 0);
    };

    let prop_id = if connect {
        KSPROPERTY_ONESHOT_RECONNECT
    } else {
        KSPROPERTY_ONESHOT_DISCONNECT
    };

    let mut seen_topo_ids = HashSet::<String>::new();

    for i in 0..count {
        let Ok(endpoint) = collection.Item(i) else {
            continue;
        };
        let endpoint_id = endpoint
            .GetId()
            .ok()
            .map(|p| pwstr_to_string_free(p).to_ascii_uppercase())
            .unwrap_or_default();

        let Ok(topology): windows::core::Result<IDeviceTopology> =
            endpoint.Activate(CLSCTX_ALL, None)
        else {
            continue;
        };
        let Ok(connector) = topology.GetConnector(0) else {
            continue;
        };
        let Ok(connected_to) = connector.GetConnectedTo() else {
            continue;
        };
        let Ok(topo_id_pwstr) = connected_to.GetDeviceIdConnectedTo() else {
            continue;
        };
        let topo_id = pwstr_to_string_free(topo_id_pwstr);
        if topo_id.is_empty() {
            continue;
        }
        let topo_upper = topo_id.to_ascii_uppercase();

        let ep_matches_hint = endpoint_hints.iter().any(|h| endpoint_id.contains(h));
        if !(topo_upper.contains(mac_compact) || endpoint_id.contains(mac_compact) || ep_matches_hint) {
            continue;
        }
        if !seen_topo_ids.insert(topo_upper.clone()) {
            continue;
        }

        let wide_topo: Vec<u16> = topo_id.encode_utf16().chain(std::iter::once(0)).collect();
        let Ok(topo_dev): windows::core::Result<IMMDevice> =
            enumerator.GetDevice(PCWSTR(wide_topo.as_ptr()))
        else {
            continue;
        };
        let Ok(ks): windows::core::Result<IKsControl> = topo_dev.Activate(CLSCTX_ALL, None) else {
            continue;
        };

        matched += 1;
        let mut prop = KSIDENTIFIER::default();
        prop.Anonymous.Anonymous.Set = KSPROPSETID_BTAUDIO;
        prop.Anonymous.Anonymous.Id = prop_id;
        prop.Anonymous.Anonymous.Flags = KSPROPERTY_TYPE_GET;

        let mut bytes_returned = 0u32;
        let res = ks.KsProperty(
            &prop,
            size_of::<KSIDENTIFIER>() as u32,
            std::ptr::null_mut(),
            0,
            &mut bytes_returned,
        );
        if res.is_ok() {
            succeeded += 1;
            logger::info(
                "bluetooth",
                &format!("IKsControl oneshot ok for {topo_id} (connect={connect})"),
            );
        } else {
            logger::warn(
                "bluetooth",
                &format!("KsProperty failed for {topo_id} (connect={connect}): {res:?}"),
            );
        }
    }

    (matched, succeeded)
}

unsafe fn invoke_bt_ks_ioctl_for_category(
    category: &GUID,
    mac_compact: &str,
    containers: &HashSet<[u8; 16]>,
    connect: bool,
    seen_paths: &mut HashSet<String>,
) -> (usize, usize) {
    let mut matched = 0usize;
    let mut succeeded = 0usize;

    let Ok(dev_info) = SetupDiGetClassDevsW(
        Some(category),
        None,
        None,
        DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
    ) else {
        return (0, 0);
    };

    let prop_id = if connect {
        KSPROPERTY_ONESHOT_RECONNECT
    } else {
        KSPROPERTY_ONESHOT_DISCONNECT
    };

    let mut index = 0u32;
    loop {
        let mut if_data = SP_DEVICE_INTERFACE_DATA {
            cbSize: size_of::<SP_DEVICE_INTERFACE_DATA>() as u32,
            ..Default::default()
        };
        if SetupDiEnumDeviceInterfaces(dev_info, None, category, index, &mut if_data).is_err() {
            break;
        }
        index += 1;

        let mut required_size = 0u32;
        let _ = SetupDiGetDeviceInterfaceDetailW(
            dev_info,
            &if_data,
            None,
            0,
            Some(&mut required_size),
            None,
        );
        if required_size < size_of::<SP_DEVICE_INTERFACE_DETAIL_DATA_W>() as u32
            || required_size > 4096
        {
            continue;
        }

        let buf_len = (required_size as usize + 3) / 4;
        let mut detail_buf = vec![0u32; buf_len];
        let detail_ptr = detail_buf.as_mut_ptr() as *mut SP_DEVICE_INTERFACE_DETAIL_DATA_W;
        (*detail_ptr).cbSize = size_of::<SP_DEVICE_INTERFACE_DETAIL_DATA_W>() as u32;

        let mut dev_data = SP_DEVINFO_DATA {
            cbSize: size_of::<SP_DEVINFO_DATA>() as u32,
            ..Default::default()
        };
        if SetupDiGetDeviceInterfaceDetailW(
            dev_info,
            &if_data,
            Some(detail_ptr),
            required_size,
            None,
            Some(&mut dev_data),
        )
        .is_err()
        {
            continue;
        }

        let mut id_buf = [0u16; 512];
        if SetupDiGetDeviceInstanceIdW(dev_info, &dev_data, Some(&mut id_buf), None).is_err() {
            continue;
        }
        let inst_id = read_utf16_nul(&id_buf).to_ascii_uppercase();
        if !inst_id.starts_with("BTH") {
            continue;
        }

        let cid_match = read_dev_container_id(dev_info, &dev_data)
            .map(|c| containers.contains(&c))
            .unwrap_or(false);
        if !(inst_id.contains(mac_compact) || cid_match) {
            continue;
        }

        let path_start = std::ptr::addr_of!((*detail_ptr).DevicePath) as *const u16;
        let mut path_len = 0usize;
        while path_len < 1024 && *path_start.add(path_len) != 0 {
            path_len += 1;
        }
        let path_slice = std::slice::from_raw_parts(path_start, path_len);
        let path_str = String::from_utf16_lossy(path_slice);
        let path_key = path_str.to_ascii_uppercase();
        if !seen_paths.insert(path_key) {
            continue;
        }

        let wide_path: Vec<u16> = path_str.encode_utf16().chain(std::iter::once(0)).collect();
        let share = FILE_SHARE_READ | FILE_SHARE_WRITE;
        let handle = CreateFileW(
            PCWSTR(wide_path.as_ptr()),
            FILE_GENERIC_READ.0 | FILE_GENERIC_WRITE.0,
            share,
            None,
            OPEN_EXISTING,
            FILE_FLAGS_AND_ATTRIBUTES(0),
            None,
        )
        .or_else(|_| {
            CreateFileW(
                PCWSTR(wide_path.as_ptr()),
                0,
                share,
                None,
                OPEN_EXISTING,
                FILE_FLAGS_AND_ATTRIBUTES(0),
                None,
            )
        });
        let Ok(h) = handle else {
            continue;
        };

        matched += 1;
        let mut prop = KSIDENTIFIER::default();
        prop.Anonymous.Anonymous.Set = KSPROPSETID_BTAUDIO;
        prop.Anonymous.Anonymous.Id = prop_id;
        prop.Anonymous.Anonymous.Flags = KSPROPERTY_TYPE_GET;

        let mut bytes_returned = 0u32;
        let res = DeviceIoControl(
            h,
            IOCTL_KS_PROPERTY,
            Some(&prop as *const KSIDENTIFIER as *const _),
            size_of::<KSIDENTIFIER>() as u32,
            None,
            0,
            Some(&mut bytes_returned),
            None,
        );
        let _ = CloseHandle(h);
        if res.is_ok() {
            succeeded += 1;
            logger::info(
                "bluetooth",
                &format!("KS IOCTL oneshot ok for {inst_id} (connect={connect})"),
            );
        } else {
            logger::warn(
                "bluetooth",
                &format!("KS IOCTL failed for {inst_id} (connect={connect}): {res:?}"),
            );
        }
    }

    let _ = SetupDiDestroyDeviceInfoList(dev_info);
    (matched, succeeded)
}

unsafe fn invoke_bt_ks_ioctl_fallback(
    mac_compact: &str,
    containers: &HashSet<[u8; 16]>,
    connect: bool,
) -> (usize, usize) {
    let mut seen_paths = HashSet::<String>::new();
    let (m1, s1) = invoke_bt_ks_ioctl_for_category(
        &KSCATEGORY_TOPOLOGY,
        mac_compact,
        containers,
        connect,
        &mut seen_paths,
    );
    let (m2, s2) = invoke_bt_ks_ioctl_for_category(
        &KSCATEGORY_AUDIO,
        mac_compact,
        containers,
        connect,
        &mut seen_paths,
    );
    (m1 + m2, s1 + s2)
}

unsafe fn ioctl_disconnect_acl(address_u64: u64) -> bool {
    let params = BLUETOOTH_FIND_RADIO_PARAMS {
        dwSize: size_of::<BLUETOOTH_FIND_RADIO_PARAMS>() as u32,
    };
    let mut radio = HANDLE::default();
    let Ok(hfind) = BluetoothFindFirstRadio(&params, &mut radio) else {
        return false;
    };

    let mut any_ok = false;
    loop {
        if !radio.is_invalid() {
            let mut bytes = 0u32;
            let addr = address_u64;
            let res = DeviceIoControl(
                radio,
                IOCTL_BTH_DISCONNECT_DEVICE,
                Some(&addr as *const u64 as *const _),
                size_of::<u64>() as u32,
                None,
                0,
                Some(&mut bytes),
                None,
            );
            if res.is_ok() {
                any_ok = true;
            }
            let _ = CloseHandle(radio);
        }
        radio = HANDLE::default();
        if BluetoothFindNextRadio(hfind, &mut radio).is_err() {
            break;
        }
    }
    let _ = BluetoothFindRadioClose(hfind);
    any_ok
}

pub fn toggle_device_connection(
    address_u64: u64,
    device_name: &str,
    connect: bool,
) -> Result<BluetoothToggleResult, String> {
    let address_u64 = address_u64 & 0x0000_FFFF_FFFF_FFFF;
    if address_u64 == 0 {
        return Err("无效的蓝牙设备地址。".into());
    }
    let mac_compact = format_mac_compact(address_u64);
    let label = if device_name.trim().is_empty() {
        format_mac(address_u64)
    } else {
        device_name.trim().to_string()
    };

    let (containers, endpoint_hints) = collect_device_container_and_endpoints(&mac_compact);
    logger::info(
        "bluetooth",
        &format!(
            "toggle start: label={label}, mac={mac_compact}, connect={connect}, containers={}, endpoint_hints={}",
            containers.len(),
            endpoint_hints.len()
        ),
    );

    let (audio_matched, audio_ok, acl_ok) = unsafe {
        let init = CoInitializeEx(None, COINIT_MULTITHREADED);
        let should_uninit = init.is_ok() && init != RPC_E_CHANGED_MODE;
        let (mut matched, mut ok) =
            invoke_bt_audio_oneshot(&mac_compact, &endpoint_hints, connect);
        if ok == 0 {
            let (km, ko) = invoke_bt_ks_ioctl_fallback(&mac_compact, &containers, connect);
            matched += km;
            ok += ko;
        }
        let acl = if !connect {
            ioctl_disconnect_acl(address_u64)
        } else {
            false
        };
        if should_uninit {
            CoUninitialize();
        }
        (matched, ok, acl)
    };

    if !connect {
        if audio_ok > 0 || acl_ok {
            logger::info(
                "bluetooth",
                &format!("disconnected {label} (audio_ok={audio_ok}/{audio_matched}, acl_ok={acl_ok})"),
            );
            return Ok(BluetoothToggleResult {
                ok: true,
                connected: false,
                message: format!("已断开 {label}"),
                opened_settings_fallback: false,
            });
        }
        logger::warn(
            "bluetooth",
            &format!("disconnect failed for {label} (audio_matched={audio_matched})"),
        );
        return Ok(BluetoothToggleResult {
            ok: false,
            connected: true,
            message: format!("未能断开 {label}，请检查蓝牙状态"),
            opened_settings_fallback: false,
        });
    }

    if audio_ok > 0 {
        logger::info(
            "bluetooth",
            &format!("connected {label} (audio_ok={audio_ok}/{audio_matched})"),
        );
        return Ok(BluetoothToggleResult {
            ok: true,
            connected: true,
            message: format!("已连接 {label}"),
            opened_settings_fallback: false,
        });
    }

    if audio_matched > 0 {
        logger::warn(
            "bluetooth",
            &format!("connect failed for {label} (audio_matched={audio_matched})"),
        );
        return Ok(BluetoothToggleResult {
            ok: false,
            connected: false,
            message: format!("未能连接 {label}，请确认设备已开机且在附近"),
            opened_settings_fallback: false,
        });
    }

    // Never auto-pop Windows Bluetooth settings; inform the user directly so they can use Ctrl+Enter if needed.
    logger::warn(
        "bluetooth",
        &format!("no connectable audio interface matched for {label} (mac={mac_compact})"),
    );
    Ok(BluetoothToggleResult {
        ok: false,
        connected: false,
        message: format!("{label} 暂不支持直接发起连接，请在设备端唤醒或按 Ctrl+Enter 打开蓝牙设置"),
        opened_settings_fallback: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_mac_addresses() {
        let addr: u64 = 0x0000_AA11_BB22_CC33;
        assert_eq!(format_mac(addr), "AA:11:BB:22:CC:33");
        assert_eq!(format_mac_compact(addr), "AA11BB22CC33");
    }

    #[test]
    fn classifies_and_sorts_bluetooth_devices() {
        assert_eq!(classify_cod(0x00240404), ("headset", true));
        assert_eq!(classify_cod(0x00240414), ("audio", true));
        assert_eq!(classify_cod(0x00000580), ("peripheral", false));
        assert_eq!(classify_cod(0x005A020C), ("phone", false));

        let mut list = vec![
            BluetoothDeviceEntry {
                address: "11:11:11:11:11:11".into(),
                address_u64: 1,
                name: "MX Master 3S".into(),
                connected: true,
                is_audio: false,
                category: "peripheral".into(),
                battery: Some(72),
            },
            BluetoothDeviceEntry {
                address: "22:22:22:22:22:22".into(),
                address_u64: 2,
                name: "AirPods Pro".into(),
                connected: false,
                is_audio: true,
                category: "headset".into(),
                battery: None,
            },
            BluetoothDeviceEntry {
                address: "33:33:33:33:33:33".into(),
                address_u64: 3,
                name: "Sony WH-1000XM5".into(),
                connected: true,
                is_audio: true,
                category: "headset".into(),
                battery: Some(85),
            },
        ];
        sort_devices(&mut list);
        assert_eq!(list[0].name, "Sony WH-1000XM5");
        assert_eq!(list[1].name, "AirPods Pro");
        assert_eq!(list[2].name, "MX Master 3S");
    }
}
