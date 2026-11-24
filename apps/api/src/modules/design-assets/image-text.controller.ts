import { Controller, GoneException, Header, Post } from "@nestjs/common";

@Controller("design-assets")
export class ImageTextController {
  @Post(":id/text-regions")
  @Header("Cache-Control", "private, no-store")
  retiredImageText() {
    throw new GoneException("修改图片文字已停用");
  }
}
