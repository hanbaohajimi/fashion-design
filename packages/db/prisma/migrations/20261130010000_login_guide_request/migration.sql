CREATE TABLE "login_guide_requests" (
    "user_id" TEXT PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
