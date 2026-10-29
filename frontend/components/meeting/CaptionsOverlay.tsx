"use client";

import React, { useRef, useEffect, useState } from "react";
import { useMeeting } from "@/lib/meeting-context";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";
import { Globe, Volume2, VolumeX, Headphones } from "lucide-react";

export function CaptionsOverlay() {
  const {
    captions,
    isCaptionsEnabled,
    captionSize,
    translationLanguage,
    setTranslationLanguage,
    isVoiceTranslationEnabled,
    setIsVoiceTranslationEnabled,
    activeInterpretingSpeaker,
  } = useMeeting();
  const scrollRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [isVisible, setIsVisible] = useState(true);
  const fadeTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Auto-scroll to latest caption
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }

    // Reset auto-fade timer on every caption update (8 seconds of silence)
    setIsVisible(true);
    if (fadeTimeoutRef.current) clearTimeout(fadeTimeoutRef.current);
    fadeTimeoutRef.current = setTimeout(() => {
      setIsVisible(false);
    }, 8000);

    return () => {
      if (fadeTimeoutRef.current) clearTimeout(fadeTimeoutRef.current);
    };
  }, [captions]);

  if (!isCaptionsEnabled && !isVoiceTranslationEnabled) return null;
  if (captions.length === 0 && !activeInterpretingSpeaker) return null;

  const isTranslated = Boolean(translationLanguage && translationLanguage !== 'original');

  return (
    <div ref={containerRef} className="absolute inset-0 pointer-events-none z-50 flex items-end justify-center pb-8">
      <AnimatePresence>
        {(isVisible || Boolean(activeInterpretingSpeaker)) && (
          <motion.div 
            drag
            dragConstraints={containerRef}
            dragMomentum={false}
            dragElastic={0.1}
            initial={{ opacity: 0, y: 10, scale: captionSize * 0.95 }}
            animate={{ opacity: 1, y: 0, scale: captionSize }}
            exit={{ opacity: 0, y: 10, scale: captionSize * 0.95 }}
            transition={{ duration: 0.25 }}
            style={{ scale: captionSize, transformOrigin: "bottom center" }}
            className="bg-black/75 backdrop-blur-md px-6 py-4 rounded-2xl pointer-events-auto shadow-2xl border border-white/10 w-fit max-w-[calc(100%-2rem)] md:max-w-2xl cursor-grab active:cursor-grabbing"
          >
            {(isTranslated || isVoiceTranslationEnabled || activeInterpretingSpeaker) && (
              <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] font-semibold text-brand-green/90 mb-2 uppercase tracking-wider">
                <div className="flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-brand-green" />
                  <span>
                    {isTranslated
                      ? `Live Translation (${translationLanguage.toUpperCase()})`
                      : "Live Captions"}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  {activeInterpretingSpeaker && (
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-brand-green/20 text-brand-green border border-brand-green/30 animate-pulse normal-case">
                      <Headphones className="w-3 h-3" />
                      <span>Interpreting {activeInterpretingSpeaker}...</span>
                    </span>
                  )}

                  <button
                    type="button"
                    onPointerDownCapture={(e) => e.stopPropagation()}
                    onClick={() => {
                      const next = !isVoiceTranslationEnabled;
                      setIsVoiceTranslationEnabled(next);
                      if (next && (!translationLanguage || translationLanguage === 'original')) {
                        setTranslationLanguage('en');
                      }
                    }}
                    title={
                      isVoiceTranslationEnabled
                        ? "Disable Translate to Speech (Voice Interpreter)"
                        : "Enable Translate to Speech (Voice Interpreter)"
                    }
                    className={cn(
                      "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold transition-colors border",
                      isVoiceTranslationEnabled
                        ? "bg-brand-green text-black border-brand-green"
                        : "bg-white/10 text-white/75 border-white/15 hover:bg-white/20"
                    )}
                  >
                    {isVoiceTranslationEnabled ? (
                      <>
                        <Volume2 className="w-3 h-3" />
                        <span>Voice ON</span>
                      </>
                    ) : (
                      <>
                        <VolumeX className="w-3 h-3" />
                        <span>Voice OFF</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
            
            <div 
              className="flex flex-col gap-2 overflow-y-auto max-h-[160px] no-scrollbar"
              ref={scrollRef as any}
              onPointerDownCapture={(e) => e.stopPropagation()}
              onWheelCapture={(e) => e.stopPropagation()}
              onTouchStartCapture={(e) => e.stopPropagation()}
            >
              {captions.map((caption, idx) => (
                <div 
                  key={`${caption.userId}-${caption.name}-${idx}`}
                  className="flex items-start gap-2 text-white text-sm sm:text-base md:text-lg transition-all duration-150"
                  style={{ textShadow: "0 1px 3px rgba(0,0,0,0.9)" }}
                >
                  <span className="font-semibold text-brand-green whitespace-nowrap shrink-0">
                    {caption.name}:
                  </span>
                  <span className={cn(
                    "leading-snug font-medium transition-colors",
                    !caption.isFinal ? "text-white/75 italic" : "text-white"
                  )}>
                    {caption.text}
                    {!caption.isFinal && (
                      <span className="inline-block w-1.5 h-1.5 rounded-full bg-brand-green ml-1.5 animate-pulse" />
                    )}
                  </span>
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
