import "dotenv/config";
import mysql from "mysql2/promise";

const parsedPoolSize = Number(process.env.DB_POOL_SIZE);

const pool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: Number(process.env.DB_PORT),
    connectionLimit: Number.isInteger(parsedPoolSize) && parsedPoolSize > 0 ? parsedPoolSize : 10,
    decimalNumbers: true,
});

export default pool;
