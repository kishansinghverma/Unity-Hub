import { KeyboardEvent, MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import {
    AirVent,
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    CircleDot,
    Cpu,
    Focus,
    HouseWifi,
    Import,
    LucideIcon,
    Play,
    Power,
    PowerOff,
    Projector,
    RefreshCw,
    SkipBack,
    SkipForward,
    Speaker,
    Tv,
    Undo2,
    Volume1,
    Volume2,
    VolumeX
} from "lucide-react";
import { Button, Container, Header, HeaderSubheader, Segment } from "semantic-ui-react";
import { toast } from "react-toastify";
import { PostParams, Url } from "../../common/constants";
import { handleError, handleJsonResponse } from "../../operations/utils";
import "./remote.css";

type RemoteCommand = {
    Id: string;
    Name: string;
};

type RemoteDevice = {
    Id: number | string;
    Name: string;
    CommandList: RemoteCommand[];
};

type RouteMode = "hivemq" | "oakter";

type Status = {
    isConnected: boolean;
    mqttConnected?: boolean;
    oakterConnected?: boolean;
};

type DeviceCategory = "airconditioner" | "speaker" | "projector" | "tv" | "generic";

type DeviceClassificationRule = {
    category: DeviceCategory;
    keywords: string[];
};

const DEVICE_CLASSIFICATION_RULES: DeviceClassificationRule[] = [
    { category: "airconditioner", keywords: ["ac", "air conditioner", "airconditioner", "cooler"] },
    { category: "speaker", keywords: ["speaker", "soundbar", "audio", "boat", "govo"] },
    { category: "projector", keywords: ["projector", "beamer"] },
    { category: "tv", keywords: ["tv", "television", "smart tv"] }
];
const DEVICE_ICONS: Record<DeviceCategory, LucideIcon> = {
    airconditioner: AirVent,
    speaker: Speaker,
    projector: Projector,
    tv: Tv,
    generic: Cpu
};

let audioContext: AudioContext | null = null;

const playRemoteClick = (context: AudioContext, isRepeat: boolean) => {
    const now = context.currentTime;
    const oscillator = context.createOscillator();
    const gain = context.createGain();

    oscillator.type = "triangle";
    oscillator.frequency.setValueAtTime(isRepeat ? 420 : 520, now);
    oscillator.frequency.exponentialRampToValueAtTime(180, now + 0.02);
    gain.gain.setValueAtTime(isRepeat ? 0.055 : 0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.025);

    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
    };
    oscillator.start(now);
    oscillator.stop(now + 0.025);
};

const playFeedback = (isRepeat = false) => {
    try {
        if (typeof navigator !== "undefined" && navigator.vibrate) {
            navigator.vibrate(isRepeat ? 6 : 10);
        }

        const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
        if (!AudioContextClass) return;
        audioContext ??= new AudioContextClass();

        if (audioContext.state === "suspended") {
            void audioContext.resume().then(() => playRemoteClick(audioContext!, isRepeat)).catch(() => undefined);
        } else {
            playRemoteClick(audioContext, isRepeat);
        }
    } catch (error) {
        console.warn("Device feedback failed", error);
    }
};

const RemoteSkeleton = () => (
    <div className="remote-loading" role="status" aria-label="Loading remote controls">
        <span className="remote-sr-only">Loading remote controls</span>
        {Array.from({ length: 2 }).map((_, deviceIndex) => (
            <section className="remote-skeleton-device" key={deviceIndex}>
                <div className="remote-skeleton-device-title">
                    <span className="remote-skeleton remote-skeleton-device-icon" />
                    <span className="remote-skeleton remote-skeleton-device-name" />
                </div>
                <div className="remote-skeleton-command-grid">
                    {Array.from({ length: 8 }).map((__, commandIndex) => (
                        <span className="remote-skeleton-command" key={commandIndex}>
                            <span className="remote-skeleton remote-skeleton-command-icon" />
                            <span className="remote-skeleton remote-skeleton-command-label" />
                        </span>
                    ))}
                </div>
            </section>
        ))}
    </div>
);

export const RemotePage = () => {
    const [pressedCommandKey, setPressedCommandKey] = useState<string | null>(null);
    const [connectionState, setConnectionState] = useState<{ checking: boolean; mqttConnected: boolean; oakterConnected: boolean }>({
        checking: true,
        mqttConnected: false,
        oakterConnected: false
    });
    const [routeOverride, setRouteOverride] = useState<RouteMode | null>(null);
    const [devices, setDevices] = useState<RemoteDevice[]>([]);
    const [isLoadingDevices, setIsLoadingDevices] = useState(true);
    const [isRefreshingDevices, setIsRefreshingDevices] = useState(false);
    const repeatIntervalRef = useRef<number | null>(null);

    const updateDevices = (response: RemoteDevice[]) => {
        if (!Array.isArray(response)) throw new Error("Invalid device catalog received from server");
        setDevices(response.map(device => ({
            ...device,
            CommandList: device.CommandList.map(command => ({
                ...command,
                Id: String(command.Id)
            }))
        })));
    };

    const syncDevices = () => {
        setIsRefreshingDevices(true);
        fetch(Url.OakterRemoteSyncDevices)
            .then((response) => handleJsonResponse<RemoteDevice[]>(response))
            .then((json) => {
                updateDevices(json);
                toast.success("Devices refreshed");
            })
            .catch(handleError)
            .finally(() => setIsRefreshingDevices(false));
    };

    useEffect(() => {
        fetch(Url.OakterRemoteDevices)
            .then((response) => handleJsonResponse<RemoteDevice[]>(response))
            .then(updateDevices)
            .catch(handleError)
            .finally(() => setIsLoadingDevices(false));
    }, []);

    const issueCommand = (commandId: string, remoteId: number | string) => {
        fetch(Url.OakterRemoteCommand, { ...PostParams, body: JSON.stringify({ commandId, remoteId, route: routeOverride ?? "auto" }) })
            .then(response => handleJsonResponse<string>(response))
            .catch(handleError);
    };

    const stopCommandRepeat = () => {
        if (repeatIntervalRef.current !== null) {
            window.clearInterval(repeatIntervalRef.current);
            repeatIntervalRef.current = null;
        }
    };

    const press = (commandKey: string, commandId: string, remoteId: number | string) => {
        setPressedCommandKey(commandKey);

        playFeedback();
        issueCommand(commandId, remoteId);

        stopCommandRepeat();
        repeatIntervalRef.current = window.setInterval(() => {
            playFeedback(true);
            issueCommand(commandId, remoteId);
        }, 200);
    };

    const release = (commandKey: string) => {
        setPressedCommandKey((current) => (current === commandKey ? null : current));
        stopCommandRepeat();
    };

    // Cleanup interval on unmount
    useEffect(() => stopCommandRepeat, []);

    const getDeviceCategory = (deviceName: string): DeviceCategory => {
        const normalizedName = deviceName.toLowerCase();
        const matchedRule = DEVICE_CLASSIFICATION_RULES.find((rule) =>
            rule.keywords.some((keyword) => normalizedName.includes(keyword))
        );

        return matchedRule?.category ?? "generic";
    };

    const commandIconMap = useMemo(() => {
        const explicitMap: Record<string, LucideIcon> = {
            on: Power,
            off: PowerOff,
            mute: VolumeX,
            play: Play,
            next: SkipForward,
            previous: SkipBack,
            up: ArrowUp,
            down: ArrowDown,
            left: ArrowLeft,
            right: ArrowRight,
            back: Undo2,
            focus: Focus,
            input: Import,
            "temp up": ArrowUp,
            "temp down": ArrowDown,
            "volume up": Volume2,
            "volume down": Volume1
        };

        const keywordRules: Array<{ keywords: string[]; icon: LucideIcon }> = [
            { keywords: ["power off", "off"], icon: PowerOff },
            { keywords: ["power on", "on"], icon: Power },
            { keywords: ["mute"], icon: VolumeX },
            { keywords: ["volume up", "vol up"], icon: Volume2 },
            { keywords: ["volume down", "vol down"], icon: Volume1 },
            { keywords: ["temp up"], icon: ArrowUp },
            { keywords: ["temp down"], icon: ArrowDown },
            { keywords: ["previous", "prev"], icon: SkipBack },
            { keywords: ["next"], icon: SkipForward },
            { keywords: ["play"], icon: Play },
            { keywords: ["left"], icon: ArrowLeft },
            { keywords: ["right"], icon: ArrowRight },
            { keywords: ["up"], icon: ArrowUp },
            { keywords: ["down"], icon: ArrowDown },
            { keywords: ["back"], icon: Undo2 },
            { keywords: ["focus"], icon: Focus },
            { keywords: ["input"], icon: Cpu }
        ];

        const map: Record<string, LucideIcon> = {};
        for (const device of devices) {
            for (const command of device.CommandList) {
                const normalizedName = command.Name.trim().toLowerCase();
                if (map[normalizedName]) continue;

                const explicit = explicitMap[normalizedName];
                if (explicit) {
                    map[normalizedName] = explicit;
                    continue;
                }

                const matchedRule = keywordRules.find((rule) =>
                    rule.keywords.some((keyword) => normalizedName.includes(keyword))
                );
                map[normalizedName] = matchedRule?.icon ?? CircleDot;
            }
        }

        return map;
    }, [devices]);

    useEffect(() => {
        let isMounted = true;
        const checkConnection = () => {
            fetch(Url.OakterRemoteIsConnected)
                .then(response => handleJsonResponse<Status>(response))
                .then((json) => {
                    if (!isMounted) return;
                    const mqttConnected = Boolean(json?.mqttConnected);
                    const oakterConnected = Boolean(json?.oakterConnected ?? (!json?.mqttConnected && json?.isConnected));
                    setConnectionState({ checking: false, mqttConnected, oakterConnected });
                })
                .catch(() => {
                    if (isMounted) setConnectionState({ checking: false, mqttConnected: false, oakterConnected: false });
                });
        };

        checkConnection();
        const timerId = window.setInterval(checkConnection, 15000);
        return () => {
            isMounted = false;
            window.clearInterval(timerId);
        };
    }, []);

    const effectiveRoute: RouteMode = routeOverride ?? (!connectionState.checking && !connectionState.mqttConnected && connectionState.oakterConnected ? "oakter" : "hivemq");

    const activeConnection = (() => {
        if (connectionState.checking) return { cls: "checking", label: "Checking" };
        if (effectiveRoute === "hivemq") return connectionState.mqttConnected ? { cls: "hivemq", label: "HiveMQ" } : { cls: "disconnected", label: "Disconnected" };
        return connectionState.oakterConnected ? { cls: "oakter", label: "Oakter" } : { cls: "disconnected", label: "Disconnected" };
    })();

    const toggleRouteMode = () => {
        setRouteOverride(effectiveRoute === "hivemq" ? "oakter" : "hivemq");
    };

    return (
        <Container className="remote-page">
            <Segment className="remote-devices-container">
                <div className="remote-devices">
                    <div className="remote-page-header">
                        <div className="remote-page-title-wrap">
                            <div className="remote-title-icon">
                                <HouseWifi size={28} strokeWidth={1.5} />
                            </div>
                            <Header as="h2" className="remote-page-title">
                                Smart Remote
                                <HeaderSubheader>
                                    {isLoadingDevices ? "Loading devices…" : `Control center · ${devices.length} devices`}
                                </HeaderSubheader>
                            </Header>
                        </div>
                        <div className="remote-page-actions">
                            <Button
                                basic
                                className="remote-refresh-button"
                                disabled={isRefreshingDevices}
                                loading={isRefreshingDevices}
                                onClick={syncDevices}
                                aria-label="Sync devices"
                                title="Sync devices"
                            >
                                <RefreshCw size={16} aria-hidden />
                                Sync
                            </Button>
                            <span className={`stat-value ${activeConnection.cls}`} aria-live="polite" title={activeConnection.label}>
                                <span className="stat-label">{activeConnection.label}</span>
                            </span>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={effectiveRoute === "hivemq"}
                                aria-label={`Command route: ${effectiveRoute === "hivemq" ? "HiveMQ" : "Oakter"}`}
                                className={`remote-route-toggle ${effectiveRoute}${routeOverride ? " manual" : ""}`}
                                onClick={toggleRouteMode}
                                title={routeOverride ? `Manual override (${effectiveRoute}) — resets on reload` : `Auto (${effectiveRoute}) — click to switch`}
                            >
                                <span className={`remote-route-label${effectiveRoute === "oakter" ? " active" : ""}`}>Oakter</span>
                                <span className="remote-route-track" aria-hidden>
                                    <span className="remote-route-thumb" />
                                </span>
                                <span className={`remote-route-label${effectiveRoute === "hivemq" ? " active" : ""}`}>HiveMQ</span>
                            </button>
                        </div>
                    </div>
                    {isLoadingDevices ? <RemoteSkeleton /> : devices.map((device) => {
                        const deviceCategory = getDeviceCategory(device.Name);
                        const DeviceFallbackIcon = DEVICE_ICONS[deviceCategory];
                        return (
                            <section key={device.Id} className={`remote-device-section remote-device-${deviceCategory}`}>
                                <div className="remote-device-title-row">
                                    <Header as="h3" className="remote-device-title">
                                        <span className="remote-device-icon">
                                            <DeviceFallbackIcon className="remote-device-fallback-lucide" aria-hidden />
                                        </span>
                                        <Header.Content>
                                            {device.Name}
                                            <HeaderSubheader>{device.CommandList.length} controls</HeaderSubheader>
                                        </Header.Content>
                                    </Header>
                                </div>

                                <div className="remote-command-grid">
                                    {device.CommandList.map((command) => {
                                        const commandKey = `${device.Id}-${command.Id}`;
                                        const CommandIcon = commandIconMap[command.Name.trim().toLowerCase()] ?? CircleDot;
                                        return (
                                            <Button
                                                key={command.Id}
                                                basic
                                                className={`remote-command-button${pressedCommandKey === commandKey ? " pressed" : ""}`}
                                                onPointerDown={() => press(commandKey, command.Id, device.Id)}
                                                onPointerUp={() => release(commandKey)}
                                                onPointerLeave={() => release(commandKey)}
                                                onPointerCancel={() => release(commandKey)}
                                                onBlur={() => release(commandKey)}
                                                onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
                                                    if (event.repeat) return;
                                                    if (event.key === " " || event.key === "Enter") {
                                                        press(commandKey, command.Id, device.Id);
                                                    }
                                                }}
                                                onKeyUp={(event: KeyboardEvent<HTMLButtonElement>) => {
                                                    if (event.key === " " || event.key === "Enter") {
                                                        release(commandKey);
                                                    }
                                                }}
                                                onClick={(event: MouseEvent<HTMLButtonElement>) => {
                                                    // Keep focus for keyboard users, blur only for pointer clicks.
                                                    if (event.detail > 0) {
                                                        (event.currentTarget as HTMLButtonElement).blur();
                                                    }
                                                }}
                                                aria-label={`${device.Name} - ${command.Name}`}
                                            >
                                                <span className="remote-command-icon-wrap">
                                                    <CommandIcon className="remote-command-fallback-icon" aria-hidden />
                                                </span>
                                                <span className="remote-command-label">{command.Name}</span>
                                            </Button>
                                        );
                                    })}
                                </div>
                            </section>
                        );
                    })}
                </div>
            </Segment>
        </Container>
    );
};
