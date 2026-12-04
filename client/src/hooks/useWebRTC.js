import { useEffect, useRef, useState, useCallback } from 'react';
import { supabase } from '../supabaseClient';

const buildIceServers = () => {
    const iceServers = [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' }
    ];

    const turnUrl = import.meta.env.VITE_TURN_URL;
    if (turnUrl) {
        const turnServer = { urls: turnUrl };
        if (import.meta.env.VITE_TURN_USERNAME) {
            turnServer.username = import.meta.env.VITE_TURN_USERNAME;
        }
        if (import.meta.env.VITE_TURN_CREDENTIAL) {
            turnServer.credential = import.meta.env.VITE_TURN_CREDENTIAL;
        }
        iceServers.push(turnServer);
    }

    return { iceServers };
};

const ICE_SERVERS = buildIceServers();

export const useWebRTC = (callId, isInitiator, user, onCallEnded) => {
    const [localStream, setLocalStream] = useState(null);
    const [remoteStreams, setRemoteStreams] = useState(new Map());
    const [participants, setParticipants] = useState([]);

    const localStreamRef = useRef(null);
    const remoteStreamsRef = useRef(new Map());
    const peerConnections = useRef(new Map());
    const pendingCandidates = useRef(new Map());
    const disconnectTimers = useRef(new Map());

    const myPeerId = useRef(Math.random().toString(36).substring(2, 9));
    const channelRef = useRef(null);
    const usernameRef = useRef(user?.username || user?.full_name || 'Unknown');
    const onCallEndedRef = useRef(onCallEnded);

    useEffect(() => {
        usernameRef.current = user?.username || user?.full_name || 'Unknown';
    }, [user?.username, user?.full_name]);

    useEffect(() => {
        onCallEndedRef.current = onCallEnded;
    }, [onCallEnded]);

    const clearDisconnectTimer = useCallback((peerId) => {
        const timer = disconnectTimers.current.get(peerId);
        if (timer) {
            clearTimeout(timer);
            disconnectTimers.current.delete(peerId);
        }
    }, []);

    const removePeer = useCallback((peerId) => {
        clearDisconnectTimer(peerId);
        const pc = peerConnections.current.get(peerId);
        if (pc) {
            pc.ontrack = null;
            pc.onicecandidate = null;
            pc.onconnectionstatechange = null;
            pc.oniceconnectionstatechange = null;
            pc.close();
            peerConnections.current.delete(peerId);
        }
        remoteStreamsRef.current.delete(peerId);
        setRemoteStreams(new Map(remoteStreamsRef.current));
        setParticipants(prev => prev.filter(p => p.socketId !== peerId));
        pendingCandidates.current.delete(peerId);
    }, [clearDisconnectTimer]);

    const createPeerConnection = useCallback((peerId, username) => {
        const existingPc = peerConnections.current.get(peerId);
        if (existingPc && existingPc.signalingState !== 'closed') {
            return existingPc;
        }

        const pc = new RTCPeerConnection(ICE_SERVERS);

        const activeStream = localStreamRef.current;
        if (activeStream) {
            activeStream.getTracks().forEach(track => {
                pc.addTrack(track, activeStream);
            });
        }

        pc.ontrack = (event) => {
            let stream = event.streams && event.streams[0];
            if (!stream) {
                stream = remoteStreamsRef.current.get(peerId) || new MediaStream();
                if (!stream.getTracks().some(t => t.id === event.track.id)) {
                    stream.addTrack(event.track);
                }
            }
            remoteStreamsRef.current.set(peerId, stream);
            setRemoteStreams(new Map(remoteStreamsRef.current));
        };

        pc.onicecandidate = (event) => {
            if (event.candidate && channelRef.current) {
                channelRef.current.send({
                    type: 'broadcast',
                    event: 'call:ice-candidate',
                    payload: {
                        targetPeerId: peerId,
                        fromPeerId: myPeerId.current,
                        candidate: event.candidate
                    }
                });
            }
        };

        pc.onconnectionstatechange = () => {
            const state = pc.connectionState;
            console.log(`Connection state with ${username}:`, state);

            if (state === 'connected') {
                clearDisconnectTimer(peerId);
            } else if (state === 'disconnected') {
                clearDisconnectTimer(peerId);
                const timer = setTimeout(() => {
                    const current = peerConnections.current.get(peerId);
                    if (current && (current.connectionState === 'disconnected' || current.connectionState === 'failed')) {
                        removePeer(peerId);
                    }
                }, 5000);
                disconnectTimers.current.set(peerId, timer);
            } else if (state === 'failed') {
                console.warn(`WebRTC connection failed with ${username}; attempting ICE restart.`);
                try {
                    if (pc.signalingState === 'stable' && typeof pc.restartIce === 'function') {
                        pc.restartIce();
                    }
                } catch (err) {
                    console.warn('ICE restart warning:', err);
                }
                clearDisconnectTimer(peerId);
                const timer = setTimeout(() => {
                    const current = peerConnections.current.get(peerId);
                    if (current && current.connectionState === 'failed') {
                        removePeer(peerId);
                    }
                }, 4000);
                disconnectTimers.current.set(peerId, timer);
            } else if (state === 'closed') {
                removePeer(peerId);
            }
        };

        peerConnections.current.set(peerId, pc);
        setParticipants(prev => {
            if (prev.some(p => p.socketId === peerId)) return prev;
            return [...prev, { socketId: peerId, username }];
        });

        return pc;
    }, [clearDisconnectTimer, removePeer]);

    const drainPendingCandidates = useCallback(async (pc, peerId) => {
        const candidates = pendingCandidates.current.get(peerId) || [];
        pendingCandidates.current.delete(peerId);
        for (const candidate of candidates) {
            try {
                await pc.addIceCandidate(new RTCIceCandidate(candidate));
            } catch (err) {
                console.warn('Failed to add queued ICE candidate:', err);
            }
        }
    }, []);

    const startCall = useCallback(async (isVideo = true) => {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: isVideo,
                audio: true
            });
            localStreamRef.current = stream;
            setLocalStream(stream);
            return stream;
        } catch (err) {
            console.error('Error accessing media devices:', err);
            throw err;
        }
    }, []);

    const createOffer = useCallback(async (peerId, username) => {
        try {
            const pc = createPeerConnection(peerId, username);
            if (pc.signalingState !== 'stable') {
                return;
            }
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);

            if (channelRef.current) {
                await channelRef.current.send({
                    type: 'broadcast',
                    event: 'call:offer',
                    payload: {
                        targetPeerId: peerId,
                        fromPeerId: myPeerId.current,
                        fromUsername: usernameRef.current,
                        offer: pc.localDescription
                    }
                });
            }
        } catch (err) {
            console.error('Failed to create offer:', err);
        }
    }, [createPeerConnection]);

    const handleOffer = useCallback(async ({ offer, fromPeerId, fromUsername }) => {
        try {
            const pc = createPeerConnection(fromPeerId, fromUsername);

            if (pc.signalingState !== 'stable') {
                // Polite peer rolls back local offer; impolite peer ignores colliding offer
                if (myPeerId.current > fromPeerId) {
                    await pc.setLocalDescription({ type: 'rollback' });
                } else {
                    return;
                }
            }

            await pc.setRemoteDescription(new RTCSessionDescription(offer));
            await drainPendingCandidates(pc, fromPeerId);

            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);

            if (channelRef.current) {
                await channelRef.current.send({
                    type: 'broadcast',
                    event: 'call:answer',
                    payload: {
                        targetPeerId: fromPeerId,
                        fromPeerId: myPeerId.current,
                        answer: pc.localDescription
                    }
                });
            }
        } catch (err) {
            console.error('Failed to handle offer:', err);
        }
    }, [createPeerConnection, drainPendingCandidates]);

    const handleAnswer = useCallback(async ({ answer, fromPeerId }) => {
        try {
            const pc = peerConnections.current.get(fromPeerId);
            if (pc && pc.signalingState === 'have-local-offer') {
                await pc.setRemoteDescription(new RTCSessionDescription(answer));
                await drainPendingCandidates(pc, fromPeerId);
            }
        } catch (err) {
            console.error('Failed to handle answer:', err);
        }
    }, [drainPendingCandidates]);

    const handleIceCandidate = useCallback(async ({ candidate, fromPeerId }) => {
        if (!candidate) return;
        const pc = peerConnections.current.get(fromPeerId);
        if (pc && pc.remoteDescription) {
            try {
                await pc.addIceCandidate(new RTCIceCandidate(candidate));
            } catch (err) {
                console.warn('Failed to add ICE candidate:', err);
            }
        } else {
            const candidates = pendingCandidates.current.get(fromPeerId) || [];
            candidates.push(candidate);
            pendingCandidates.current.set(fromPeerId, candidates);
        }
    }, []);

    const toggleAudio = useCallback(() => {
        const stream = localStreamRef.current;
        if (stream) {
            const audioTrack = stream.getAudioTracks()[0];
            if (audioTrack) {
                audioTrack.enabled = !audioTrack.enabled;
                return audioTrack.enabled;
            }
        }
        return false;
    }, []);

    const toggleVideo = useCallback(() => {
        const stream = localStreamRef.current;
        if (stream) {
            const videoTrack = stream.getVideoTracks()[0];
            if (videoTrack) {
                videoTrack.enabled = !videoTrack.enabled;
                return videoTrack.enabled;
            }
        }
        return false;
    }, []);

    const endCall = useCallback((shouldBroadcastEnd = true) => {
        const stream = localStreamRef.current;
        if (stream) {
            stream.getTracks().forEach(track => track.stop());
            localStreamRef.current = null;
            setLocalStream(null);
        }

        disconnectTimers.current.forEach(timer => clearTimeout(timer));
        disconnectTimers.current.clear();

        peerConnections.current.forEach(pc => {
            pc.ontrack = null;
            pc.onicecandidate = null;
            pc.onconnectionstatechange = null;
            pc.close();
        });
        peerConnections.current.clear();

        remoteStreamsRef.current.clear();
        setRemoteStreams(new Map());
        setParticipants([]);
        pendingCandidates.current.clear();

        if (shouldBroadcastEnd && channelRef.current) {
            channelRef.current.send({
                type: 'broadcast',
                event: 'call:ended',
                payload: { callId }
            });
        }
    }, [callId]);

    const hasLocalStream = Boolean(localStream);

    useEffect(() => {
        if (!hasLocalStream || !callId) return;

        const channel = supabase.channel(`call-${callId}`);
        channelRef.current = channel;

        channel
            .on('broadcast', { event: 'call:peer_joined' }, ({ payload }) => {
                if (!payload || payload.peerId === myPeerId.current) return;
                const { peerId, username } = payload;

                // Announce presence back so peers arriving around the same time always discover each other
                channel.send({
                    type: 'broadcast',
                    event: 'call:peer_present',
                    payload: {
                        targetPeerId: peerId,
                        fromPeerId: myPeerId.current,
                        username: usernameRef.current
                    }
                });

                // Deterministic offerer rule prevents simultaneous-offer SDP glare
                if (myPeerId.current < peerId && !peerConnections.current.has(peerId)) {
                    createOffer(peerId, username);
                }
            })
            .on('broadcast', { event: 'call:peer_present' }, ({ payload }) => {
                if (!payload || payload.targetPeerId !== myPeerId.current) return;
                const { fromPeerId, username } = payload;

                if (myPeerId.current < fromPeerId && !peerConnections.current.has(fromPeerId)) {
                    createOffer(fromPeerId, username);
                }
            })
            .on('broadcast', { event: 'call:offer' }, ({ payload }) => {
                if (!payload || payload.targetPeerId !== myPeerId.current) return;
                handleOffer(payload);
            })
            .on('broadcast', { event: 'call:answer' }, ({ payload }) => {
                if (!payload || payload.targetPeerId !== myPeerId.current) return;
                handleAnswer(payload);
            })
            .on('broadcast', { event: 'call:ice-candidate' }, ({ payload }) => {
                if (!payload || payload.targetPeerId !== myPeerId.current) return;
                handleIceCandidate(payload);
            })
            .on('broadcast', { event: 'call:user-left' }, ({ payload }) => {
                if (!payload || payload.peerId === myPeerId.current) return;
                removePeer(payload.peerId);
            })
            .on('broadcast', { event: 'call:ended' }, () => {
                onCallEndedRef.current?.();
            });

        channel.subscribe((status) => {
            if (status === 'SUBSCRIBED') {
                channel.send({
                    type: 'broadcast',
                    event: 'call:peer_joined',
                    payload: {
                        peerId: myPeerId.current,
                        username: usernameRef.current
                    }
                });
            }
        });

        return () => {
            if (channelRef.current) {
                channelRef.current.send({
                    type: 'broadcast',
                    event: 'call:user-left',
                    payload: { peerId: myPeerId.current }
                });
                channelRef.current = null;
            }
            supabase.removeChannel(channel);
        };
    }, [callId, hasLocalStream, createOffer, handleOffer, handleAnswer, handleIceCandidate, removePeer]);

    return {
        localStream,
        remoteStreams,
        participants,
        startCall,
        createOffer,
        toggleAudio,
        toggleVideo,
        endCall
    };
};
