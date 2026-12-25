"use client";

import Image from "next/image";
import Link from "next/link";
import { useRef } from "react";
import { BRAND_NAME } from "../../brand";
import { RunwayGallery, type RunwayGalleryHandle } from "./RunwayGallery";
import { lookImage, packshot } from "./lookbook-data";
import styles from "./public-landing.module.css";

function DesignStory({ onViewShirt }: { onViewShirt: () => void }) {
  const shirt = packshot(0, 1, true);
  return (
    <section id="process" className={styles.story} aria-labelledby="lookbook-story-title">
      <div className={styles.storyMeta}><span>设计手记　/　LOOK 01</span><i lang="en">Somewhere Else</i></div>
      <div className={styles.storyHead}>
        <h2 id="lookbook-story-title">一件蓝白条纹衬衫的设计拆解</h2>
        <p>顺着袖口的一道蓝线，看条纹如何经过肩部，又怎样在敞开的门襟两侧框出白色背心。</p>
      </div>
      <div className={styles.spread}>
        <figure>
          <div className={styles.frame} role="img" aria-label="放大的蓝白衬衫面料，领口和前襟的条纹交错">
            <div className={styles.textile} style={shirt} />
          </div>
          <figcaption>
            <span><i>01</i>面料</span>
            <h3>先定条纹的方向</h3>
            <p>窄蓝条沿衣身向下排列，到了领座转为横向。翻领折下来，条纹又换了方向。</p>
          </figcaption>
        </figure>
        <figure>
          <div className={styles.frame} role="img" aria-label="蓝白条纹衬衫平铺款式，标出肩线和弧形下摆">
            <div className={styles.flat} style={shirt}>
              <span className={styles.shoulderTag} aria-hidden="true">肩线</span>
              <span className={styles.hemTag} aria-hidden="true">弧形下摆</span>
            </div>
          </div>
          <figcaption>
            <span><i>02</i>版型</span>
            <h3>给敞穿留出余量</h3>
            <p>肩部留出松量，门襟两侧的衣片可以自然分开。弧形下摆垂在裤腰外。</p>
          </figcaption>
        </figure>
        <figure>
          <div className={`${styles.frame} ${styles.finished}`}>
            <Image src={lookImage(0, true)} width={571} height={1010} alt="Somewhere Else 成衣造型，敞穿的条纹衬衫搭配白背心、牛仔裤和棕色编织腰带" unoptimized />
            <button className={styles.viewShirt} type="button" onClick={onViewShirt} aria-label="查看蓝白条纹衬衫款式单">
              <span>
                <span>查看款式单</span>
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path d="M10 3v14M3 10h14" />
                </svg>
              </span>
            </button>
          </div>
          <figcaption>
            <span><i>03</i>搭配</span>
            <h3>把白色留在中间</h3>
            <p>白背心在条纹之间留出一条亮色，棕色编织腰带在两片浅蓝之间划出腰线。</p>
          </figcaption>
        </figure>
      </div>
      <div className={styles.credit}>
        <span>造型与单品影像　NOWHERE® Lookbook, Vol. 01</span>
        <a href="#inspiration">回到秀场
          <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <path d="M10 18V3m-6 6 6-6 6 6" />
          </svg>
        </a>
      </div>
    </section>
  );
}

export function PublicLanding() {
  const gallery = useRef<RunwayGalleryHandle>(null);
  return (
    <div id="top" className={styles.page} data-public-landing>
      <main>
        <RunwayGallery ref={gallery} />
        <DesignStory onViewShirt={() => gallery.current?.showPiece(0, 1)} />
      </main>
      <footer className={styles.footer}>
        <div className={styles.footerRow}>
          <span className={styles.footerBrand} lang="en">{BRAND_NAME}</span>
          <Link href="/login">进入设计工作室
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <path d="M4 16 16 4M5 4h11v11" />
            </svg>
          </Link>
        </div>
      </footer>
    </div>
  );
}
