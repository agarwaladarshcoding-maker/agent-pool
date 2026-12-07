import React, { useEffect, useRef, useState } from 'react';

interface MarqueeTextProps extends React.HTMLAttributes<HTMLSpanElement> {
  text: string;
  /** Hover the text itself, or the whole sidebar row it lives in. */
  hoverOn?: 'self' | 'row';
}

const SPEED_PX_PER_SEC = 40;

/**
 * Truncated text that slides left and right on hover so the full name can be read.
 * It only animates when the text is actually cut off and motion is allowed.
 */
export function MarqueeText({
  text,
  hoverOn = 'self',
  className,
  ...rest
}: MarqueeTextProps): React.ReactElement {
  const clipRef = useRef<HTMLSpanElement | null>(null);
  const contentRef = useRef<HTMLSpanElement | null>(null);
  const hoveredRef = useRef(false);
  const [vars, setVars] = useState<React.CSSProperties>({});
  const [phase, setPhase] = useState<'idle' | 'left' | 'right'>('idle');

  const start = () => {
    const clip = clipRef.current;
    const content = contentRef.current;
    if (!clip || !content) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const distance = content.scrollWidth - clip.clientWidth;
    if (distance <= 0) return;
    setVars({
      '--ap-marquee-distance': `${distance}px`,
      '--ap-marquee-duration': `${Math.round((distance / SPEED_PX_PER_SEC) * 1000)}ms`,
    } as React.CSSProperties);
    setPhase('left');
  };

  const stop = () => {
    hoveredRef.current = false;
    setPhase('idle');
  };

  useEffect(() => {
    if (hoverOn !== 'row') return;
    const target = clipRef.current?.closest('.ap-chat-item') as HTMLElement | null;
    if (!target) return;
    const enter = () => {
      hoveredRef.current = true;
      start();
    };
    target.addEventListener('mouseenter', enter);
    target.addEventListener('mouseleave', stop);
    return () => {
      target.removeEventListener('mouseenter', enter);
      target.removeEventListener('mouseleave', stop);
    };
  }, [hoverOn]);

  const onTransitionEnd = (event: React.TransitionEvent<HTMLSpanElement>) => {
    if (event.target !== contentRef.current || event.propertyName !== 'transform') return;
    if (!hoveredRef.current) return;
    setPhase((prev) => (prev === 'left' ? 'right' : 'left'));
  };

  const phaseClass =
    phase === 'left' ? 'ap-marquee-left' : phase === 'right' ? 'ap-marquee-right' : '';

  return (
    <span
      ref={clipRef}
      className={`ap-marquee ${className ?? ''}`}
      onMouseEnter={
        hoverOn === 'self'
          ? () => {
              hoveredRef.current = true;
              start();
            }
          : undefined
      }
      onMouseLeave={hoverOn === 'self' ? stop : undefined}
      {...rest}
    >
      <span
        ref={contentRef}
        className={`ap-marquee-inner ${phaseClass}`}
        style={vars}
        onTransitionEnd={onTransitionEnd}
      >
        {text}
      </span>
    </span>
  );
}
