import { describe, expect, test } from "vitest";
import { convertForPosting } from "../../../src/core/postingConvert";
import { postingCopyTargetFor, postingCopyTargets } from "../../../src/core/postingCopyTargets";
import { fromSiteNotation } from "../../../src/core/ruby";
import type { PostingSiteId } from "../../../src/models/posting";

/**
 * `.txt` に入っている投稿サイトの書き方も、行き先の書き方へ直す（1.38.0）。
 * カクヨムのバックアップから取り込んだ `.txt` をアルファポリス宛てにコピーすると、
 * 傍点の `《《…》》` が記号のまま残っていた（直していたのは `.md` 用の書き方だけだった）
 */
describe("本文に入っている投稿サイトの書き方も、行き先に合わせる", () => {
  const to = (site: PostingSiteId, text: string) => convertForPosting(text, postingCopyTargetFor(site)).text;
  const style = (label: string, text: string) =>
    convertForPosting(text, postingCopyTargets([]).find((one) => one.label.startsWith(label))!).text;

  test("カクヨムの傍点は、なろう・アルファポリスではルビでの代用になる", () => {
    for (const site of ["narou", "alphapolis"] as const) {
      expect(to(site, "《《だれか》》がいた")).toBe("｜だれか《・・・》がいた");
    }
  });

  test("ルビで代用した傍点は、カクヨム・ネオページの傍点になる", () => {
    for (const site of ["kakuyomu", "neopage"] as const) {
      expect(to(site, "｜だれか《・・・》がいた")).toBe("《《だれか》》がいた");
    }
  });

  test("行き先と同じ書き方は、1字も変えない", () => {
    expect(to("kakuyomu", "《《だれか》》")).toBe("《《だれか》》");
    // 中黒の数が字数と違っても、作者が書いたとおりに残す
    expect(to("narou", "|だれか《・》")).toBe("|だれか《・》");
  });

  test("どのサイトでも通るルビは、書いてあるとおりに残す", () => {
    const text = "｜漢字《かんじ》と|半角《はんかく》と港《みなと》と技《火炎》と《本の題》";
    for (const site of ["narou", "kakuyomu", "alphapolis", "neopage"] as const) expect(to(site, text)).toBe(text);
  });

  test("丸括弧のルビには触らない", () => {
    for (const site of ["narou", "kakuyomu", "alphapolis", "note"] as const) {
      expect(to(site, "漢字(かんじ)と漢字（かんじ）")).toBe("漢字(かんじ)と漢字（かんじ）");
    }
  });

  test("アルファポリスの別記法は、どのサイトでも通るルビにする", () => {
    expect(to("narou", "#霧__きり__#と#だれか__・・・__#")).toBe("｜霧《きり》と｜だれか《・・・》");
    // 縦線の無い傍点も、カクヨムとネオページでは傍点の書き方にする。なろうではそのまま通る（2027-01-01）
    expect(to("kakuyomu", "これは大事《・・》だ。港《みなと》へ")).toBe("これは《《大事》》だ。港《みなと》へ");
    expect(to("neopage", "大事《・・》")).toBe("《《大事》》");
    expect(to("narou", "これは大事《・・》だ。")).toBe("これは大事《・・》だ。");
    expect(to("kakuyomu", "#だれか__・・・__#")).toBe("《《だれか》》");
  });

  test("note では、ルビは括弧書き、傍点は印だけを外す", () => {
    expect(to("note", "《《だれか》》と｜だれか《・・・》と｜漢字《かんじ》と港《みなと》")).toBe(
      "だれかとだれかと漢字（かんじ）と港（みなと）"
    );
    // 縦線の無い《》は、読みがかなのときだけルビと読む（括弧として使った所を変えない）
    expect(to("note", "技《火炎》と《本の題》")).toBe("技《火炎》と《本の題》");
    // 表の区切りを、ルビの縦線と読まない
    expect(to("note", "a | 港《みなと》")).toBe("a | 港（みなと）");
  });

  test("note の傍点の断りは、サイトの書き方の傍点でも出る", () => {
    const warned = (text: string) => convertForPosting(text, postingCopyTargetFor("note")).note!.warnings;
    expect(warned("《《だれか》》")).toEqual(warned("{{だれか}}"));
    expect(warned("だれか")).not.toEqual(warned("{{だれか}}"));
  });

  test("note のコードの中は変えない", () => {
    expect(to("note", "```\n《《だれか》》\n```")).toContain("《《だれか》》");
  });

  test("別記法と HTML でも直す", () => {
    expect(style("アルファポリス（別記法）", "《《だれか》》と｜漢字《かんじ》")).toBe("#だれか__・・・__#と#漢字__かんじ__#");
    expect(style("HTML", "｜漢字《かんじ》")).toBe("<ruby>漢字<rt>かんじ</rt></ruby>");
    expect(style("HTML", "《《だれか》》")).toBe(style("HTML", "{{だれか}}"));
  });

  test("拡張機能の書き方と混ざっていても、それぞれ1回だけ直す", () => {
    expect(to("narou", "{漢字|かんじ}《《だれか》》{{そこ}}")).toBe("｜漢字《かんじ》｜だれか《・・・》｜そこ《・・》");
    expect(to("kakuyomu", "{漢字|かんじ}《《だれか》》{{そこ}}")).toBe("｜漢字《かんじ》《《だれか》》《《そこ》》");
  });

  test(".md 化してからコピーしたものと、傍点の答えが同じになる", () => {
    const text = "　《《だれか》》の声。｜大事《・・》な｜漢字《かんじ》。";
    for (const site of ["narou", "kakuyomu", "alphapolis", "neopage", "note"] as const) {
      expect(to(site, text)).toBe(to(site, fromSiteNotation(text)));
    }
  });
});
