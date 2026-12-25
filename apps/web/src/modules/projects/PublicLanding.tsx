"use client";

import Image from "next/image";
import Link from "next/link";
import { BRAND_NAME } from "../../brand";
import { RunwayGallery } from "./RunwayGallery";
import { lookImage, packshot } from "./lookbook-data";
import styles from "./public-landing.module.css";

function DesignStory() {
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
            <span>01 / 面料</span>
            <h3>先定条纹的方向</h3>
            <p>窄蓝条沿衣身向下排列。到了袖口，<br />横向条纹把衣料转折的位置标了出来。</p>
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
            <span>02 / 版型</span>
            <h3>给敞穿留出余量</h3>
            <p>肩部留出松量，两侧衣片可以自然分开。<br />弧形下摆让衬衫自然垂在裤腰外。</p>
          </figcaption>
        </figure>
        <figure>
          <div className={`${styles.frame} ${styles.finished}`}>
            <Image src={lookImage(0)} width={914} height={1616} alt="Somewhere Else 成衣造型，敞穿的条纹衬衫搭配白背心、牛仔裤和棕色编织腰带" unoptimized />
          </div>
          <figcaption>
            <span>03 / 搭配</span>
            <h3>把白色留在中间</h3>
            <p>白背心接住两侧条纹，编织腰带划出腰线。<br />俯拍时，领口和袖口仍然清楚。</p>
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
  return (
    <div id="top" className={styles.page} data-public-landing>
      <main>
        <RunwayGallery />
        <DesignStory />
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
