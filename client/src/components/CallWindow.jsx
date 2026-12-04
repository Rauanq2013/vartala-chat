import React, { useEffect, useRef, useState } from 'react';
import { useWebRTC } from '../hooks/useWebRTC';

const CallWindow = ({ callId, isVideo, isInitiator = true, onEnd, participants: initialParticipants, user }) => {
    const onEndRef = useRef(onEnd);
    useEffect(() => {
        onEndRef.current = onEnd;
    }, [onEnd]);

    const {
        localStream,
        remoteStreams,
        participants,
        startCall,
        createOffer,
        toggleAudio,
        toggleVideo,
        endCall
    } = useWebRTC(callId, isInitiator, user, () => onEndRef.current?.());

    const [isAudioEnabled, setIsAudioEnabled] = useState(true);
    const [isVideoEnabled, setIsVideoEnabled] = useState(isVideo);
    const localVideoRef = useRef(null);

    useEffect(() => {
        let cancelled = false;
        startCall(isVideo).then(stream => {
            if (cancelled) {
                stream.getTracks().forEach(track => track.stop());
                return;
            }
            if (localVideoRef.current) {
                localVideoRef.current.srcObject = stream;
            }

            (initialParticipants || []).forEach(p => {
                createOffer(p.socketId, p.username);
            });
        }).catch(err => {
            if (cancelled) return;
            alert('Could not access camera/microphone: ' + err.message);
            onEndRef.current?.();
        });

        return () => {
            cancelled = true;
            endCall(false);
        };
    }, []);

    useEffect(() => {
        if (localVideoRef.current && localStream) {
            localVideoRef.current.srcObject = localStream;
        }
    }, [localStream]);

    const handleToggleAudio = () => {
        const enabled = toggleAudio();
        setIsAudioEnabled(enabled);
    };

    const handleToggleVideo = () => {
        const enabled = toggleVideo();
        setIsVideoEnabled(enabled);
    };

    const handleEndCall = () => {
        endCall(true);
        onEndRef.current?.();
    };

    const displayedStreams = Array.from(remoteStreams.entries()).slice(0, 6);
    const gridCols = displayedStreams.length === 1 ? 1 : displayedStreams.length <= 4 ? 2 : 3;

    return (
        <div style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: '#000',
            zIndex: 1000,
            display: 'flex',
            flexDirection: 'column'
        }}>
            {/* Header */}
            <div style={{
                padding: '1rem',
                backgroundColor: 'rgba(0, 0, 0, 0.8)',
                color: 'white',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center'
            }}>
                <h3 style={{ margin: 0 }}>
                    {isVideo ? '📹' : '🎙️'} Call - {participants.length + 1} participant{participants.length !== 0 ? 's' : ''}
                </h3>
                {remoteStreams.size > 6 && (
                    <span style={{ fontSize: '0.875rem', opacity: 0.7 }}>
                        Showing 6 of {remoteStreams.size} participants
                    </span>
                )}
            </div>

            {/* Video Grid */}
            <div style={{
                flex: 1,
                display: 'grid',
                gridTemplateColumns: `repeat(${gridCols}, 1fr)`,
                gap: '0.5rem',
                padding: '0.5rem',
                overflow: 'auto'
            }}>
                {/* Local Video */}
                <div style={{
                    position: 'relative',
                    backgroundColor: '#1a1a1a',
                    borderRadius: '8px',
                    overflow: 'hidden',
                    aspectRatio: '16/9'
                }}>
                    <video
                        ref={localVideoRef}
                        autoPlay
                        muted
                        playsInline
                        style={{
                            width: '100%',
                            height: '100%',
                            objectFit: 'cover',
                            transform: 'scaleX(-1)'
                        }}
                    />
                    <div style={{
                        position: 'absolute',
                        bottom: '0.5rem',
                        left: '0.5rem',
                        backgroundColor: 'rgba(0, 0, 0, 0.7)',
                        color: 'white',
                        padding: '0.25rem 0.5rem',
                        borderRadius: '4px',
                        fontSize: '0.875rem'
                    }}>
                        You {!isVideoEnabled && '(Video Off)'}
                    </div>
                </div>

                {/* Remote Videos */}
                {displayedStreams.map(([socketId, stream]) => {
                    const participant = participants.find(p => p.socketId === socketId);
                    return (
                        <RemoteVideo
                            key={socketId}
                            stream={stream}
                            username={participant?.username || 'Unknown'}
                        />
                    );
                })}
            </div>

            {/* Controls */}
            <div style={{
                padding: '1.5rem',
                backgroundColor: 'rgba(0, 0, 0, 0.8)',
                display: 'flex',
                justifyContent: 'center',
                gap: '1rem'
            }}>
                <button
                    onClick={handleToggleAudio}
                    className="btn"
                    style={{
                        width: '60px',
                        height: '60px',
                        borderRadius: '50%',
                        backgroundColor: isAudioEnabled ? 'var(--bg-tertiary)' : 'var(--danger)',
                        fontSize: '1.5rem',
                        border: 'none',
                        color: 'white',
                        cursor: 'pointer'
                    }}
                    title={isAudioEnabled ? 'Mute' : 'Unmute'}
                >
                    {isAudioEnabled ? '🎙️' : '🔇'}
                </button>

                {isVideo && (
                    <button
                        onClick={handleToggleVideo}
                        className="btn"
                        style={{
                            width: '60px',
                            height: '60px',
                            borderRadius: '50%',
                            backgroundColor: isVideoEnabled ? 'var(--bg-tertiary)' : 'var(--danger)',
                            fontSize: '1.5rem',
                            border: 'none',
                            color: 'white',
                            cursor: 'pointer'
                        }}
                        title={isVideoEnabled ? 'Turn Off Video' : 'Turn On Video'}
                    >
                        {isVideoEnabled ? '📹' : '🔇'}
                    </button>
                )}

                <button
                    onClick={handleEndCall}
                    className="btn btn-danger"
                    style={{
                        width: '60px',
                        height: '60px',
                        borderRadius: '50%',
                        fontSize: '1.5rem',
                        border: 'none',
                        color: 'white',
                        cursor: 'pointer'
                    }}
                    title="End Call"
                >
                    📞
                </button>
            </div>
        </div>
    );
};

const RemoteVideo = ({ stream, username }) => {
    const videoRef = useRef(null);
    const [autoplayBlocked, setAutoplayBlocked] = useState(false);

    useEffect(() => {
        const el = videoRef.current;
        if (!el || !stream) return;

        el.srcObject = stream;
        el.muted = false;

        const tryPlay = () => {
            const playPromise = el.play();
            if (playPromise && typeof playPromise.catch === 'function') {
                playPromise
                    .then(() => setAutoplayBlocked(false))
                    .catch((err) => {
                        if (err.name === 'NotAllowedError') {
                            setAutoplayBlocked(true);
                        }
                    });
            }
        };

        tryPlay();
        stream.addEventListener('addtrack', tryPlay);
        return () => {
            stream.removeEventListener('addtrack', tryPlay);
        };
    }, [stream]);

    return (
        <div style={{
            position: 'relative',
            backgroundColor: '#1a1a1a',
            borderRadius: '8px',
            overflow: 'hidden',
            aspectRatio: '16/9'
        }}>
            <video
                ref={videoRef}
                autoPlay
                playsInline
                style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'cover'
                }}
            />
            {autoplayBlocked && (
                <button
                    onClick={() => {
                        videoRef.current?.play().then(() => setAutoplayBlocked(false)).catch(() => {});
                    }}
                    className="btn btn-primary"
                    style={{
                        position: 'absolute',
                        top: '50%',
                        left: '50%',
                        transform: 'translate(-50%, -50%)',
                        zIndex: 2,
                        padding: '0.5rem 1rem',
                        fontSize: '0.875rem'
                    }}
                >
                    🔊 Tap to Enable Audio
                </button>
            )}
            <div style={{
                position: 'absolute',
                bottom: '0.5rem',
                left: '0.5rem',
                backgroundColor: 'rgba(0, 0, 0, 0.7)',
                color: 'white',
                padding: '0.25rem 0.5rem',
                borderRadius: '4px',
                fontSize: '0.875rem'
            }}>
                {username}
            </div>
        </div>
    );
};

export default CallWindow;
