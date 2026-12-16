// Feature-detect native Popover API and load polyfill only when missing.
if (!("popover" in HTMLElement.prototype)) {
  import("https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js").catch(() => {
    // Graceful no-op offline or if CDN is unreachable
  });
}

const header = document.querySelector(".site-header");
const inner = header?.querySelector(".header-inner");
const menu = document.getElementById("site-menu");
const navLinks = Array.from(document.querySelectorAll(".site-menu a[href^='#']"));

const isPopoverOpen = (el) => {
  try {
    return el.matches(":popover-open");
  } catch {
    return el.classList.contains(":popover-open");
  }
};

if (header && inner && menu) {
  let lastHeaderWidth = 0;
  let wasWide = false;

  const updateNavLayout = () => {
    const currentWidth = header.clientWidth;

    if (!wasWide && lastHeaderWidth > 0 && currentWidth <= lastHeaderWidth) {
      return;
    }
    lastHeaderWidth = currentWidth;

    const wasOpen = !wasWide && isPopoverOpen(menu);
    header.classList.add("is-measuring");
    header.classList.add("is-wide");

    const fitsWide = inner.scrollWidth <= inner.clientWidth;

    if (fitsWide) {
      menu.removeAttribute("popover");
      wasWide = true;
    } else {
      header.classList.remove("is-wide");
      menu.setAttribute("popover", "auto");
      wasWide = false;

      if (wasOpen && typeof menu.showPopover === "function") {
        try {
          menu.showPopover();
        } catch {
          // Ignore if polyfill hasn't initialized yet
        }
      }
    }

    requestAnimationFrame(() => {
      header.classList.remove("is-measuring");
    });
  };

  updateNavLayout();

  if ("ResizeObserver" in window) {
    const ro = new ResizeObserver(() => {
      updateNavLayout();
    });
    ro.observe(header);
    ro.observe(menu);
  } else {
    window.addEventListener("resize", updateNavLayout);
  }

  navLinks.forEach((link) => {
    link.addEventListener("click", () => {
      if (!header.classList.contains("is-wide") && isPopoverOpen(menu)) {
        if (typeof menu.hidePopover === "function") {
          menu.hidePopover();
        }
      }
    });
  });
}

// Scrollspy: mirror active link state to aria-current and provide fallback
const setAriaCurrent = (activeLink) => {
  navLinks.forEach((link) => {
    const isActive = link === activeLink;
    link.setAttribute("aria-current", isActive ? "true" : "false");
  });
};

if (CSS.supports("scroll-target-group: auto")) {
  const syncNativeTarget = () => {
    const currentLink = document.querySelector(".site-menu a:target-current");
    setAriaCurrent(currentLink);
  };

  syncNativeTarget();
  document.addEventListener("scrollend", syncNativeTarget);
} else {
  const sections = Array.from(document.querySelectorAll("main section[id]"));
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          const id = entry.target.getAttribute("id");
          const matchingLink = navLinks.find((link) => link.getAttribute("href") === `#${id}`);
          navLinks.forEach((link) => {
            const isActive = link === matchingLink;
            link.classList.toggle("target-current", isActive);
            link.setAttribute("aria-current", isActive ? "true" : "false");
          });
        }
      });
    },
    { rootMargin: "-45% 0px -45% 0px", threshold: 0 }
  );

  sections.forEach((section) => observer.observe(section));
}

// Works horizontal carousel (native scroll-snap + continuous looping via CSS order parking)
const carousel = document.querySelector(".carousel");
if (carousel) {
  const track = carousel.querySelector(".carousel-track");
  const slides = Array.from(track?.querySelectorAll(".work-slide") ?? []);
  const prevBtn = carousel.querySelector('[data-direction="previous"]');
  const nextBtn = carousel.querySelector('[data-direction="next"]');
  const markersNav = carousel.querySelector(".carousel-markers");
  const statusEl = carousel.querySelector(".carousel-status");

  if (track && slides.length > 0 && markersNav) {
    const prefersReducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
    const canLoop = slides.length >= 3;

    if (canLoop && !CSS.supports("order: sibling-count()")) {
      track.style.setProperty("--children-count", String(slides.length));
    }

    let activeIndex = 0;
    let lastSettledIndex = 0;
    let pendingTarget = null;
    let pendingTargetLeft = null;
    let pendingScrollAt = 0;
    let queuedDirection = 0;
    let pendingFromMarker = false;
    let rafId = 0;

    const markers = slides.map((slide, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "carousel-marker";
      btn.setAttribute("aria-label", slide.dataset.markerName || `Слайд ${idx + 1}`);
      btn.setAttribute("aria-current", idx === 0 ? "true" : "false");
      btn.addEventListener("click", () => goToMarker(idx));
      markersNav.appendChild(btn);
      return btn;
    });

    const setActiveMarker = (idx) => {
      if (idx === activeIndex && markers[idx]?.getAttribute("aria-current") === "true") return;
      activeIndex = idx;
      markers.forEach((m, i) => {
        m.setAttribute("aria-current", i === idx ? "true" : "false");
      });
    };

    const getVisualOrderSlides = () =>
      slides
        .map((slide, domIndex) => ({
          slide,
          domIndex,
          order: Number.parseInt(getComputedStyle(slide).order, 10) || 0,
        }))
        .sort((a, b) => a.order - b.order || a.domIndex - b.domIndex)
        .map((item) => item.slide);

    const getNearestSlideIndex = () => {
      const trackRect = track.getBoundingClientRect();
      const trackCenter = trackRect.left + trackRect.width / 2;
      let bestIdx = 0;
      let bestDist = Infinity;

      slides.forEach((slide, idx) => {
        const rect = slide.getBoundingClientRect();
        const center = rect.left + rect.width / 2;
        const dist = Math.abs(center - trackCenter);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      });
      return bestIdx;
    };

    const getCenteredScrollLeft = (slide) =>
      Math.max(
        0,
        Math.min(
          track.scrollWidth - track.clientWidth,
          slide.offsetLeft + slide.offsetWidth / 2 - track.clientWidth / 2
        )
      );

    const applyParkingWithCompensation = (anchorSlide, nextCurrent, lockOverflow = true) => {
      if (!canLoop) return;
      const beforeLeft = anchorSlide.offsetLeft;

      if (nextCurrent === null) {
        track.style.removeProperty("--current");
      } else {
        track.style.setProperty("--current", String(nextCurrent));
      }

      const afterLeft = anchorSlide.offsetLeft;
      if (afterLeft !== beforeLeft) {
        track.style.scrollSnapType = "none";
        track.style.scrollBehavior = "auto";
        if (lockOverflow) {
          track.style.overflowX = "hidden";
        }
        track.scrollLeft += afterLeft - beforeLeft;
        track.style.removeProperty("scroll-snap-type");
        track.style.removeProperty("scroll-behavior");

        if (lockOverflow) {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              track.style.removeProperty("overflow-x");
            });
          });
        }
      }
    };

    const scrollToSlide = (slide, disableSnapDuringTrip = false) => {
      const targetLeft = getCenteredScrollLeft(slide);
      pendingTargetLeft = targetLeft;
      pendingScrollAt = performance.now();

      if (disableSnapDuringTrip) {
        track.style.scrollSnapType = "none";
      }

      if (Math.abs(targetLeft - track.scrollLeft) <= 2) {
        requestAnimationFrame(() => handleSettle());
        return;
      }

      track.scrollTo({
        left: targetLeft,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    };

    const stepByDirection = (dir) => {
      const currentDomIdx = pendingTarget ?? getNearestSlideIndex();
      const visual = getVisualOrderSlides();
      const visPos = visual.indexOf(slides[currentDomIdx]);
      const nextSlide = visual[visPos + dir];

      if (!nextSlide) {
        if (canLoop) {
          queuedDirection = dir;
        }
        return;
      }

      const targetDomIdx = slides.indexOf(nextSlide);
      pendingTarget = targetDomIdx;
      pendingFromMarker = false;
      setActiveMarker(targetDomIdx);
      scrollToSlide(nextSlide, false);
    };

    const goToMarker = (targetDomIdx) => {
      const anchorIdx = getNearestSlideIndex();
      const currentDomIdx = pendingTarget ?? anchorIdx;
      if (targetDomIdx === currentDomIdx && pendingTarget === null) {
        scrollToSlide(slides[targetDomIdx], false);
        return;
      }

      if (canLoop) {
        applyParkingWithCompensation(slides[anchorIdx], null, false);
      }

      pendingTarget = targetDomIdx;
      pendingFromMarker = true;
      queuedDirection = 0;
      setActiveMarker(targetDomIdx);
      scrollToSlide(slides[targetDomIdx], true);
    };

    const updateButtons = (idx) => {
      if (!prevBtn || !nextBtn) return;
      if (canLoop) {
        prevBtn.disabled = false;
        nextBtn.disabled = false;
        return;
      }
      const atStart = idx <= 0;
      const atEnd = idx >= slides.length - 1;
      const prevWasFocused = document.activeElement === prevBtn;
      const nextWasFocused = document.activeElement === nextBtn;

      prevBtn.disabled = atStart;
      nextBtn.disabled = atEnd;

      if (atStart && prevWasFocused) nextBtn.focus();
      if (atEnd && nextWasFocused) prevBtn.focus();
    };

    const handleSettle = () => {
      if (pendingTarget !== null && pendingTargetLeft !== null) {
        const distToTarget = Math.abs(track.scrollLeft - pendingTargetLeft);
        if (distToTarget > 12 && performance.now() - pendingScrollAt < 1500) {
          return;
        }
      }

      track.style.removeProperty("scroll-snap-type");

      const settledIdx =
        pendingTarget !== null &&
        pendingTargetLeft !== null &&
        Math.abs(track.scrollLeft - pendingTargetLeft) <= 20
          ? pendingTarget
          : getNearestSlideIndex();

      const replayDir = queuedDirection;
      queuedDirection = 0;
      pendingTarget = null;
      pendingTargetLeft = null;
      pendingFromMarker = false;

      if (canLoop) {
        applyParkingWithCompensation(slides[settledIdx], settledIdx, replayDir === 0);
      }

      setActiveMarker(settledIdx);
      updateButtons(settledIdx);

      if (settledIdx !== lastSettledIndex) {
        lastSettledIndex = settledIdx;
        if (statusEl) {
          statusEl.textContent = `Слайд ${settledIdx + 1} из ${slides.length}`;
        }
      }

      if (replayDir !== 0) {
        stepByDirection(replayDir);
      }
    };

    prevBtn?.addEventListener("click", () => stepByDirection(-1));
    nextBtn?.addEventListener("click", () => stepByDirection(1));

    const cancelScriptedTrip = () => {
      if (pendingTarget === null) return;
      pendingTarget = null;
      pendingTargetLeft = null;
      pendingFromMarker = false;
      queuedDirection = 0;
      track.style.removeProperty("scroll-snap-type");
    };

    track.addEventListener("pointerdown", cancelScriptedTrip, { passive: true });
    track.addEventListener("wheel", cancelScriptedTrip, { passive: true });

    track.addEventListener("scroll", () => {
      if (pendingTarget !== null || pendingFromMarker) return;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        setActiveMarker(getNearestSlideIndex());
      });
    });

    if ("onscrollend" in window) {
      track.addEventListener("scrollend", handleSettle);
    } else {
      let scrollTimer = 0;
      track.addEventListener("scroll", () => {
        clearTimeout(scrollTimer);
        scrollTimer = setTimeout(handleSettle, 140);
      });
    }

    // Initial parking & center first slide silently
    if (canLoop) {
      track.style.setProperty("--current", "0");
    }
    track.style.scrollBehavior = "auto";
    track.scrollLeft = getCenteredScrollLeft(slides[0]);
    track.style.removeProperty("scroll-behavior");
    updateButtons(0);
  }
}

// Subtle living studio ambient background (gentle drifting glow + dot field + pointer parallax)
const ambientCanvas = document.querySelector(".ambient-bg");
if (ambientCanvas) {
  const ctx = ambientCanvas.getContext("2d");
  const colorSchemeQuery = matchMedia("(prefers-color-scheme: dark)");
  const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");

  let width = 0;
  let height = 0;
  let dpr = 1;
  let pointerX = 0.5;
  let pointerY = 0.35;
  let targetX = 0.5;
  let targetY = 0.35;
  let scrollRatio = 0;
  let animId = 0;
  let startTime = performance.now();

  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    ambientCanvas.width = Math.floor(width * dpr);
    ambientCanvas.height = Math.floor(height * dpr);
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const drawFrame = (now) => {
    if (!ctx) return;
    const isDark = colorSchemeQuery.matches;
    const elapsed = motionQuery.matches ? 0 : (now - startTime) * 0.00025;

    pointerX += (targetX - pointerX) * 0.04;
    pointerY += (targetY - pointerY) * 0.04;

    ctx.clearRect(0, 0, width, height);

    // 1. Subtle drifting studio light pools
    const x1 = width * (0.22 + Math.sin(elapsed) * 0.08 + (pointerX - 0.5) * 0.06);
    const y1 = height * (0.28 + Math.cos(elapsed * 0.8) * 0.06 - scrollRatio * 0.12);
    const r1 = Math.max(width, height) * 0.48;

    const grad1 = ctx.createRadialGradient(x1, y1, 0, x1, y1, r1);
    if (isDark) {
      grad1.addColorStop(0, "rgba(180, 154, 255, 0.075)");
      grad1.addColorStop(1, "rgba(180, 154, 255, 0)");
    } else {
      grad1.addColorStop(0, "rgba(167, 139, 250, 0.065)");
      grad1.addColorStop(1, "rgba(167, 139, 250, 0)");
    }
    ctx.fillStyle = grad1;
    ctx.fillRect(0, 0, width, height);

    const x2 = width * (0.78 + Math.cos(elapsed * 0.9) * 0.07 - (pointerX - 0.5) * 0.05);
    const y2 = height * (0.65 + Math.sin(elapsed * 0.7) * 0.07 + scrollRatio * 0.1);
    const r2 = Math.max(width, height) * 0.42;

    const grad2 = ctx.createRadialGradient(x2, y2, 0, x2, y2, r2);
    if (isDark) {
      grad2.addColorStop(0, "rgba(211, 196, 255, 0.05)");
      grad2.addColorStop(1, "rgba(211, 196, 255, 0)");
    } else {
      grad2.addColorStop(0, "rgba(140, 112, 190, 0.045)");
      grad2.addColorStop(1, "rgba(140, 112, 190, 0)");
    }
    ctx.fillStyle = grad2;
    ctx.fillRect(0, 0, width, height);

    // 2. Subtle quiet matte dot matrix that softly reacts near pointer
    const step = 44;
    const offsetY = -((window.scrollY * 0.12) % step);
    const px = pointerX * width;
    const py = pointerY * height;

    for (let x = step * 0.5; x < width; x += step) {
      for (let y = offsetY; y < height; y += step) {
        const dx = x - px;
        const dy = y - py;
        const dist = Math.hypot(dx, dy);
        const proximity = Math.max(0, 1 - dist / 260);
        const alpha = (isDark ? 0.07 : 0.065) + proximity * 0.11;

        ctx.fillStyle = isDark
          ? `rgba(210, 214, 220, ${alpha.toFixed(3)})`
          : `rgba(40, 44, 52, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, 1 + proximity * 0.75, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (!motionQuery.matches && !document.hidden) {
      animId = requestAnimationFrame(drawFrame);
    }
  };

  const restartLoop = () => {
    cancelAnimationFrame(animId);
    drawFrame(performance.now());
  };

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      cancelAnimationFrame(animId);
    } else if (!motionQuery.matches) {
      restartLoop();
    }
  });

  window.addEventListener("pointermove", (e) => {
    targetX = e.clientX / Math.max(1, width);
    targetY = e.clientY / Math.max(1, height);
  }, { passive: true });

  window.addEventListener("scroll", () => {
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    scrollRatio = window.scrollY / maxScroll;
    if (motionQuery.matches) {
      drawFrame(performance.now());
    }
  }, { passive: true });

  window.addEventListener("resize", () => {
    resize();
    if (motionQuery.matches) {
      drawFrame(performance.now());
    }
  });

  colorSchemeQuery.addEventListener("change", () => {
    if (motionQuery.matches) drawFrame(performance.now());
  });
  motionQuery.addEventListener("change", restartLoop);

  resize();
  restartLoop();
}
